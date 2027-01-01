import type { Config, Context } from "@netlify/functions";
import { and, eq, gte, lt } from "drizzle-orm";
import { db } from "../../db/index.js";
import {
  budgets,
  recurringTransactions,
  savingGoals,
  transactions,
  transfers,
  wallets,
} from "../../db/schema.js";
import { getOwnerHash } from "../lib/owner.js";
import { processDueRecurring } from "../lib/recurring.js";

const MAX_AMOUNT = 9_000_000_000_000_000;
const MAX_IMPORT_BYTES = 1_048_576;
const MAX_IMPORT_ROWS = 5_000;
const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;

class InputError extends Error {}

function json(body: unknown, status = 200) {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function text(value: unknown, label: string, maximum: number, optional = false) {
  if (optional && value === undefined) return "";
  if (typeof value !== "string") throw new InputError(`${label} không hợp lệ.`);
  const cleaned = value.trim();
  if ((!optional && !cleaned) || cleaned.length > maximum) {
    throw new InputError(`${label} phải có từ 1 đến ${maximum} ký tự.`);
  }
  return cleaned;
}

function amount(value: unknown, allowZero = false) {
  if (typeof value === "boolean" || value === null || value === undefined || value === "") {
    throw new InputError("Số tiền không hợp lệ.");
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed > MAX_AMOUNT || parsed < (allowZero ? 0 : 1)) {
    throw new InputError("Số tiền phải là số nguyên hợp lệ.");
  }
  return parsed;
}

function id(value: unknown, label = "ID") {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) throw new InputError(`${label} không hợp lệ.`);
  return parsed;
}

function validDate(value: unknown, optional = false) {
  if (optional && (value === null || value === undefined || value === "")) return null;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new InputError("Ngày phải đúng định dạng YYYY-MM-DD.");
  }
  const date = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw new InputError("Ngày phải đúng định dạng YYYY-MM-DD.");
  }
  return value;
}

function month(value: unknown) {
  if (value === undefined || value === null || value === "") {
    return new Date().toISOString().slice(0, 7);
  }
  if (typeof value !== "string" || !MONTH_PATTERN.test(value)) {
    throw new InputError("Tháng phải đúng định dạng YYYY-MM.");
  }
  return value;
}

function shiftMonth(value: string, offset: number) {
  const [year, monthNumber] = value.split("-").map(Number);
  const monthIndex = year * 12 + monthNumber - 1 + offset;
  const shiftedYear = Math.floor(monthIndex / 12);
  const shiftedMonth = ((monthIndex % 12) + 12) % 12 + 1;
  return `${String(shiftedYear).padStart(4, "0")}-${String(shiftedMonth).padStart(2, "0")}`;
}

async function body(req: Request) {
  try {
    return record(await req.json());
  } catch {
    return null;
  }
}

async function ensureDefaultWallet(ownerHash: string) {
  const [existing] = await db.select({ id: wallets.id }).from(wallets).where(
    and(eq(wallets.ownerHash, ownerHash), eq(wallets.isDefault, true)),
  );
  if (existing) return existing.id;
  try {
    const [created] = await db.insert(wallets).values({
      ownerHash,
      name: "Tiền mặt",
      currency: "VND",
      openingBalance: 0,
      isDefault: true,
    }).returning({ id: wallets.id });
    return created.id;
  } catch (error) {
    const [concurrentDefault] = await db.select({ id: wallets.id }).from(wallets).where(
      and(eq(wallets.ownerHash, ownerHash), eq(wallets.isDefault, true)),
    );
    if (concurrentDefault) return concurrentDefault.id;
    throw error;
  }
}

async function walletIsOwned(ownerHash: string, walletId: number) {
  const [wallet] = await db.select({ id: wallets.id }).from(wallets).where(
    and(eq(wallets.id, walletId), eq(wallets.ownerHash, ownerHash)),
  );
  return Boolean(wallet);
}

async function walletList(ownerHash: string) {
  await ensureDefaultWallet(ownerHash);
  const [walletRows, txRows, transferRows] = await Promise.all([
    db.select().from(wallets).where(eq(wallets.ownerHash, ownerHash)),
    db.select({
      walletId: transactions.walletId,
      type: transactions.type,
      amount: transactions.amount,
    }).from(transactions).where(eq(transactions.ownerHash, ownerHash)),
    db.select({
      fromWalletId: transfers.fromWalletId,
      toWalletId: transfers.toWalletId,
      amount: transfers.amount,
    }).from(transfers).where(eq(transfers.ownerHash, ownerHash)),
  ]);
  const balances = new Map(walletRows.map((wallet) => [wallet.id, wallet.openingBalance]));
  for (const transaction of txRows) {
    const current = balances.get(transaction.walletId) ?? 0;
    balances.set(transaction.walletId, current + (transaction.type === "income" ? 1 : -1) * transaction.amount);
  }
  for (const transfer of transferRows) {
    balances.set(transfer.fromWalletId, (balances.get(transfer.fromWalletId) ?? 0) - transfer.amount);
    balances.set(transfer.toWalletId, (balances.get(transfer.toWalletId) ?? 0) + transfer.amount);
  }
  return walletRows.map((wallet) => ({
    id: wallet.id,
    name: wallet.name,
    currency: wallet.currency,
    opening_balance: wallet.openingBalance,
    is_default: wallet.isDefault,
    balance: balances.get(wallet.id) ?? 0,
  })).sort((a, b) => Number(b.is_default) - Number(a.is_default) || a.name.localeCompare(b.name));
}

async function listBudgets(ownerHash: string, selectedMonth: string) {
  const start = `${selectedMonth}-01`;
  const end = `${shiftMonth(selectedMonth, 1)}-01`;
  const [rows, expenseRows] = await Promise.all([
    db.select().from(budgets).where(and(
      eq(budgets.ownerHash, ownerHash),
      eq(budgets.month, selectedMonth),
    )),
    db.select({
      amount: transactions.amount,
      category: transactions.category,
      walletId: transactions.walletId,
    }).from(transactions).where(and(
      eq(transactions.ownerHash, ownerHash),
      eq(transactions.type, "expense"),
      gte(transactions.date, start),
      lt(transactions.date, end),
    )),
  ]);
  const walletRows = await db.select({ id: wallets.id, name: wallets.name }).from(wallets)
    .where(eq(wallets.ownerHash, ownerHash));
  const walletNames = new Map(walletRows.map((wallet) => [wallet.id, wallet.name]));
  return rows.map((budget) => {
    const spent = expenseRows.reduce((sum, expense) => (
      expense.category.toLocaleLowerCase() === budget.category.toLocaleLowerCase()
        && (budget.walletId === null || budget.walletId === expense.walletId)
        ? sum + expense.amount
        : sum
    ), 0);
    return {
      id: budget.id,
      month: budget.month,
      category: budget.category,
      amount: budget.amount,
      wallet_id: budget.walletId,
      wallet_name: budget.walletId === null ? null : walletNames.get(budget.walletId) ?? null,
      spent,
      remaining: budget.amount - spent,
      ratio: spent / budget.amount,
      exceeded: spent > budget.amount,
    };
  }).sort((a, b) => a.category.localeCompare(b.category));
}

async function goalsList(ownerHash: string) {
  const rows = await db.select().from(savingGoals).where(eq(savingGoals.ownerHash, ownerHash));
  return rows.map((goal) => ({
    id: goal.id,
    name: goal.name,
    target_amount: goal.targetAmount,
    current_amount: goal.currentAmount,
    target_date: goal.targetDate,
    created_at: goal.createdAt,
    remaining: Math.max(0, goal.targetAmount - goal.currentAmount),
    progress: Math.min(100, goal.currentAmount / goal.targetAmount * 100),
    completed: goal.currentAmount >= goal.targetAmount,
  }));
}

async function recurringList(ownerHash: string) {
  const [rows, walletRows] = await Promise.all([
    db.select().from(recurringTransactions).where(eq(recurringTransactions.ownerHash, ownerHash)),
    db.select({ id: wallets.id, name: wallets.name }).from(wallets).where(eq(wallets.ownerHash, ownerHash)),
  ]);
  const walletNames = new Map(walletRows.map((wallet) => [wallet.id, wallet.name]));
  return rows.map((row) => ({
    id: row.id,
    type: row.type,
    amount: row.amount,
    category: row.category,
    description: row.description,
    wallet_id: row.walletId,
    wallet_name: walletNames.get(row.walletId) ?? "",
    frequency: row.frequency,
    next_date: row.nextDate,
    active: row.active,
  })).sort((a, b) => Number(b.active) - Number(a.active) || a.next_date.localeCompare(b.next_date));
}

async function analytics(ownerHash: string, selectedMonth: string) {
  const startMonth = shiftMonth(selectedMonth, -5);
  const endMonth = shiftMonth(selectedMonth, 1);
  const txRows = await db.select({
    type: transactions.type,
    amount: transactions.amount,
    category: transactions.category,
    date: transactions.date,
  }).from(transactions).where(and(
    eq(transactions.ownerHash, ownerHash),
    gte(transactions.date, `${startMonth}-01`),
    lt(transactions.date, `${endMonth}-01`),
  ));
  const totalsFor = (forMonth: string) => {
    const totals = { income: 0, expenses: 0, net: 0 };
    for (const transaction of txRows) {
      if (transaction.date.slice(0, 7) !== forMonth) continue;
      if (transaction.type === "income") totals.income += transaction.amount;
      else totals.expenses += transaction.amount;
    }
    totals.net = totals.income - totals.expenses;
    return totals;
  };
  const totals = totalsFor(selectedMonth);
  const previous = totalsFor(shiftMonth(selectedMonth, -1));
  const monthly = Array.from({ length: 6 }, (_, index) => {
    const monthValue = shiftMonth(startMonth, index);
    return { month: monthValue, ...totalsFor(monthValue) };
  });
  const categories = new Map<string, number>();
  for (const transaction of txRows) {
    if (transaction.type === "expense" && transaction.date.startsWith(`${selectedMonth}-`)) {
      categories.set(transaction.category, (categories.get(transaction.category) ?? 0) + transaction.amount);
    }
  }
  const categoryRows = [...categories].map(([category, value]) => ({ category, amount: value }))
    .sort((a, b) => b.amount - a.amount);
  const budgetRows = await listBudgets(ownerHash, selectedMonth);
  const budgetSpent = budgetRows.reduce((sum, item) => sum + item.spent, 0);
  const budgetAmount = budgetRows.reduce((sum, item) => sum + item.amount, 0);
  const savingsRate = totals.income > 0 ? totals.net / totals.income : null;
  const savingsPoints = savingsRate === null ? 0 : Math.min(50, Math.max(0, savingsRate / 0.2 * 50));
  const budgetPoints = budgetAmount > 0
    ? 50 * Math.min(1, Math.max(0, (1 - budgetSpent / budgetAmount) / 0.2))
    : null;
  const hasTransactions = txRows.some((row) => row.date.startsWith(`${selectedMonth}-`));
  const score = !hasTransactions
    ? null
    : budgetPoints !== null
      ? Math.round(savingsPoints + budgetPoints)
      : savingsRate !== null ? Math.round(savingsPoints / 50 * 100) : null;
  return {
    month: selectedMonth,
    totals,
    previous,
    change: {
      income: totals.income - previous.income,
      expenses: totals.expenses - previous.expenses,
      net: totals.net - previous.net,
    },
    savings_rate: savingsRate,
    monthly,
    categories: categoryRows,
    budgets: budgetRows,
    health: {
      score,
      savings_points: Math.round(savingsPoints),
      budget_points: budgetPoints === null ? null : Math.round(budgetPoints),
      has_budget_data: budgetAmount > 0,
      has_transactions: hasTransactions,
      method: "Tỷ lệ tiết kiệm mục tiêu 20%; nếu có ngân sách, tính thêm mức sử dụng ngân sách (100 điểm chia đều).",
    },
  };
}

function csvEscape(value: unknown) {
  const textValue = String(value ?? "");
  const safeValue = /^[=+\-@\t\r]/.test(textValue) ? `'${textValue}` : textValue;
  return `"${safeValue.replaceAll('"', '""')}"`;
}

function parseCsv(input: string) {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let index = 0; index < input.length; index += 1) {
    const character = input[index];
    if (quoted && character === '"' && input[index + 1] === '"') {
      cell += '"';
      index += 1;
    } else if (character === '"') quoted = !quoted;
    else if (!quoted && character === ",") {
      row.push(cell);
      cell = "";
    } else if (!quoted && (character === "\n" || character === "\r")) {
      if (character === "\r" && input[index + 1] === "\n") index += 1;
      row.push(cell);
      if (row.some((part) => part !== "")) rows.push(row);
      row = [];
      cell = "";
    } else cell += character;
  }
  if (quoted) throw new InputError("CSV có dấu ngoặc kép chưa đóng.");
  if (cell || row.length) {
    row.push(cell);
    if (row.some((part) => part !== "")) rows.push(row);
  }
  return rows;
}

async function handleRequest(req: Request, context: Context) {
  const ownerHash = getOwnerHash(req, context);
  const { pathname, searchParams } = new URL(req.url);
  const method = req.method;

  if (pathname === "/api/wallets") {
    if (method === "GET") return json(await walletList(ownerHash));
    if (method === "POST") {
      const payload = await body(req);
      if (!payload) return json({ error: "Dữ liệu gửi lên phải là JSON." }, 400);
      const name = text(payload.name, "Tên ví", 60);
      const openingBalance = amount(payload.opening_balance ?? 0, true);
      const current = await walletList(ownerHash);
      if (current.some((wallet) => wallet.name.toLocaleLowerCase() === name.toLocaleLowerCase())) {
        return json({ error: "Tên ví đã tồn tại." }, 400);
      }
      const [created] = await db.insert(wallets).values({
        ownerHash, name, currency: "VND", openingBalance, isDefault: false,
      }).returning();
      return json({
        id: created.id, name, currency: created.currency, opening_balance: openingBalance,
        is_default: false, balance: openingBalance,
      }, 201);
    }
  }
  const walletMatch = pathname.match(/^\/api\/wallets\/(\d+)$/);
  if (walletMatch) {
    const walletId = id(walletMatch[1], "Ví");
    if (method === "PATCH") {
      const payload = await body(req);
      if (!payload) return json({ error: "Dữ liệu gửi lên phải là JSON." }, 400);
      const [wallet] = await db.select().from(wallets).where(and(
        eq(wallets.id, walletId), eq(wallets.ownerHash, ownerHash),
      ));
      if (!wallet) return json({ error: "Không tìm thấy ví." }, 404);
      const name = text(payload.name ?? wallet.name, "Tên ví", 60);
      const openingBalance = amount(payload.opening_balance ?? wallet.openingBalance, true);
      const current = await walletList(ownerHash);
      if (current.some((item) => item.id !== walletId && item.name.toLocaleLowerCase() === name.toLocaleLowerCase())) {
        return json({ error: "Tên ví đã tồn tại." }, 400);
      }
      await db.update(wallets).set({ name, openingBalance }).where(and(
        eq(wallets.id, walletId), eq(wallets.ownerHash, ownerHash),
      ));
      const [updated] = (await walletList(ownerHash)).filter((item) => item.id === walletId);
      return json(updated);
    }
    if (method === "DELETE") {
      const [wallet] = await db.select().from(wallets).where(and(
        eq(wallets.id, walletId), eq(wallets.ownerHash, ownerHash),
      ));
      if (!wallet) return json({ error: "Không tìm thấy ví." }, 404);
      if (wallet.isDefault) return json({ error: "Không thể xóa ví mặc định." }, 400);
      const [transactionRefs, budgetRefs, recurringRefs, transferRows] = await Promise.all([
        db.select({ id: transactions.id }).from(transactions).where(and(
          eq(transactions.walletId, walletId), eq(transactions.ownerHash, ownerHash),
        )),
        db.select({ id: budgets.id }).from(budgets).where(and(
          eq(budgets.walletId, walletId), eq(budgets.ownerHash, ownerHash),
        )),
        db.select({ id: recurringTransactions.id }).from(recurringTransactions).where(and(
          eq(recurringTransactions.walletId, walletId),
          eq(recurringTransactions.ownerHash, ownerHash),
        )),
        db.select().from(transfers).where(eq(transfers.ownerHash, ownerHash)),
      ]);
      if (
        transactionRefs.length || budgetRefs.length || recurringRefs.length
        || transferRows.some((transfer) => transfer.fromWalletId === walletId || transfer.toWalletId === walletId)
      ) {
        return json({ error: "Ví đang được sử dụng; hãy chuyển hoặc xóa dữ liệu liên quan trước." }, 409);
      }
      await db.delete(wallets).where(and(
        eq(wallets.id, walletId), eq(wallets.ownerHash, ownerHash),
      ));
      return new Response(null, { status: 204 });
    }
  }

  if (pathname === "/api/transfers") {
    if (method === "GET") {
      const rows = await db.select().from(transfers).where(eq(transfers.ownerHash, ownerHash));
      const names = new Map((await db.select({ id: wallets.id, name: wallets.name }).from(wallets)
        .where(eq(wallets.ownerHash, ownerHash))).map((wallet) => [wallet.id, wallet.name]));
      return json(rows.sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id).map((row) => ({
        id: row.id, amount: row.amount, date: row.date, description: row.description,
        from_wallet_id: row.fromWalletId, from_wallet_name: names.get(row.fromWalletId),
        to_wallet_id: row.toWalletId, to_wallet_name: names.get(row.toWalletId),
      })));
    }
    if (method === "POST") {
      const payload = await body(req);
      if (!payload) return json({ error: "Dữ liệu gửi lên phải là JSON." }, 400);
      const fromWalletId = id(payload.from_wallet_id, "Ví nguồn");
      const toWalletId = id(payload.to_wallet_id, "Ví nhận");
      const transferAmount = amount(payload.amount);
      const date = validDate(payload.date);
      const description = text(payload.description ?? "", "Ghi chú", 240, true);
      if (fromWalletId === toWalletId) return json({ error: "Ví nguồn và ví nhận phải khác nhau." }, 400);
      if (!await walletIsOwned(ownerHash, fromWalletId) || !await walletIsOwned(ownerHash, toWalletId)) {
        return json({ error: "Không tìm thấy ví nguồn hoặc ví nhận." }, 400);
      }
      const walletBalances = await walletList(ownerHash);
      if ((walletBalances.find((wallet) => wallet.id === fromWalletId)?.balance ?? 0) < transferAmount) {
        return json({ error: "Số dư ví nguồn không đủ để chuyển." }, 400);
      }
      const [created] = await db.insert(transfers).values({
        ownerHash, fromWalletId, toWalletId, amount: transferAmount, date: date!, description,
      }).returning();
      return json({
        id: created.id, amount: created.amount, date: created.date, description: created.description,
        from_wallet_id: fromWalletId,
        from_wallet_name: walletBalances.find((wallet) => wallet.id === fromWalletId)?.name,
        to_wallet_id: toWalletId,
        to_wallet_name: walletBalances.find((wallet) => wallet.id === toWalletId)?.name,
      }, 201);
    }
  }
  const transferMatch = pathname.match(/^\/api\/transfers\/(\d+)$/);
  if (transferMatch && method === "DELETE") {
    const transferId = id(transferMatch[1]);
    const deleted = await db.delete(transfers).where(and(
      eq(transfers.id, transferId), eq(transfers.ownerHash, ownerHash),
    )).returning({ id: transfers.id });
    return deleted.length ? new Response(null, { status: 204 }) : json({ error: "Không tìm thấy giao dịch chuyển tiền." }, 404);
  }

  if (pathname === "/api/budgets") {
    const selectedMonth = month(searchParams.get("month") ?? undefined);
    if (method === "GET") return json(await listBudgets(ownerHash, selectedMonth));
    if (method === "POST") {
      const payload = await body(req);
      if (!payload) return json({ error: "Dữ liệu gửi lên phải là JSON." }, 400);
      const targetMonth = month(payload.month);
      const category = text(payload.category, "Danh mục", 80);
      const targetAmount = amount(payload.amount);
      const walletId = payload.wallet_id === undefined || payload.wallet_id === null || payload.wallet_id === ""
        ? null : id(payload.wallet_id, "Ví");
      if (walletId !== null && !await walletIsOwned(ownerHash, walletId)) return json({ error: "Không tìm thấy ví." }, 400);
      const current = await db.select().from(budgets).where(and(
        eq(budgets.ownerHash, ownerHash), eq(budgets.month, targetMonth),
      ));
      if (current.some((item) => item.category.toLocaleLowerCase() === category.toLocaleLowerCase()
        && item.walletId === walletId)) return json({ error: "Ngân sách cho danh mục và ví này đã tồn tại trong tháng." }, 400);
      const [created] = await db.insert(budgets).values({
        ownerHash, month: targetMonth, category, amount: targetAmount, walletId,
      }).returning({ id: budgets.id });
      return json((await listBudgets(ownerHash, targetMonth)).find((item) => item.id === created.id), 201);
    }
  }
  const budgetMatch = pathname.match(/^\/api\/budgets\/(\d+)$/);
  if (budgetMatch) {
    const budgetId = id(budgetMatch[1]);
    const [existing] = await db.select().from(budgets).where(and(
      eq(budgets.id, budgetId), eq(budgets.ownerHash, ownerHash),
    ));
    if (!existing) return json({ error: "Không tìm thấy ngân sách." }, 404);
    if (method === "DELETE") {
      await db.delete(budgets).where(and(
        eq(budgets.id, budgetId), eq(budgets.ownerHash, ownerHash),
      ));
      return new Response(null, { status: 204 });
    }
    if (method === "PATCH") {
      const payload = await body(req);
      if (!payload) return json({ error: "Dữ liệu gửi lên phải là JSON." }, 400);
      const targetMonth = month(payload.month ?? existing.month);
      const category = text(payload.category ?? existing.category, "Danh mục", 80);
      const targetAmount = amount(payload.amount ?? existing.amount);
      const walletId = payload.wallet_id === undefined
        ? existing.walletId
        : payload.wallet_id === null || payload.wallet_id === "" ? null : id(payload.wallet_id, "Ví");
      if (walletId !== null && !await walletIsOwned(ownerHash, walletId)) return json({ error: "Không tìm thấy ví." }, 400);
      const peers = await db.select().from(budgets).where(and(
        eq(budgets.ownerHash, ownerHash), eq(budgets.month, targetMonth),
      ));
      if (peers.some((item) => item.id !== budgetId
        && item.category.toLocaleLowerCase() === category.toLocaleLowerCase()
        && item.walletId === walletId)) return json({ error: "Ngân sách cho danh mục và ví này đã tồn tại trong tháng." }, 400);
      await db.update(budgets).set({
        month: targetMonth, category, amount: targetAmount, walletId,
      }).where(and(eq(budgets.id, budgetId), eq(budgets.ownerHash, ownerHash)));
      return json((await listBudgets(ownerHash, targetMonth)).find((item) => item.id === budgetId));
    }
  }

  if (pathname === "/api/goals") {
    if (method === "GET") return json(await goalsList(ownerHash));
    if (method === "POST") {
      const payload = await body(req);
      if (!payload) return json({ error: "Dữ liệu gửi lên phải là JSON." }, 400);
      const name = text(payload.name, "Tên mục tiêu", 80);
      const targetAmount = amount(payload.target_amount);
      const currentAmount = amount(payload.current_amount ?? 0, true);
      const targetDate = validDate(payload.target_date, true);
      const [created] = await db.insert(savingGoals).values({
        ownerHash, name, targetAmount, currentAmount, targetDate,
      }).returning({ id: savingGoals.id });
      return json((await goalsList(ownerHash)).find((goal) => goal.id === created.id), 201);
    }
  }
  const goalMatch = pathname.match(/^\/api\/goals\/(\d+)$/);
  if (goalMatch) {
    const goalId = id(goalMatch[1]);
    const [existing] = await db.select().from(savingGoals).where(and(
      eq(savingGoals.id, goalId), eq(savingGoals.ownerHash, ownerHash),
    ));
    if (!existing) return json({ error: "Không tìm thấy mục tiêu." }, 404);
    if (method === "DELETE") {
      await db.delete(savingGoals).where(and(
        eq(savingGoals.id, goalId), eq(savingGoals.ownerHash, ownerHash),
      ));
      return new Response(null, { status: 204 });
    }
    if (method === "PATCH") {
      const payload = await body(req);
      if (!payload) return json({ error: "Dữ liệu gửi lên phải là JSON." }, 400);
      await db.update(savingGoals).set({
        name: text(payload.name ?? existing.name, "Tên mục tiêu", 80),
        targetAmount: amount(payload.target_amount ?? existing.targetAmount),
        currentAmount: amount(payload.current_amount ?? existing.currentAmount, true),
        targetDate: validDate(payload.target_date ?? existing.targetDate, true),
      }).where(and(eq(savingGoals.id, goalId), eq(savingGoals.ownerHash, ownerHash)));
      return json((await goalsList(ownerHash)).find((goal) => goal.id === goalId));
    }
  }

  if (pathname === "/api/recurring") {
    if (method === "GET") return json(await recurringList(ownerHash));
    if (method === "POST") {
      const payload = await body(req);
      if (!payload) return json({ error: "Dữ liệu gửi lên phải là JSON." }, 400);
      const type = payload.type;
      const frequency = payload.frequency;
      if (type !== "income" && type !== "expense") throw new InputError("Loại giao dịch không hợp lệ.");
      if (frequency !== "weekly" && frequency !== "monthly" && frequency !== "yearly") {
        throw new InputError("Chu kỳ không hợp lệ.");
      }
      const walletId = id(payload.wallet_id, "Ví");
      if (!await walletIsOwned(ownerHash, walletId)) return json({ error: "Không tìm thấy ví." }, 400);
      const [created] = await db.insert(recurringTransactions).values({
        ownerHash,
        type,
        amount: amount(payload.amount),
        category: text(payload.category, "Danh mục", 80),
        description: text(payload.description ?? "", "Ghi chú", 240, true),
        walletId,
        frequency,
        nextDate: validDate(payload.next_date)!,
      }).returning({ id: recurringTransactions.id });
      return json((await recurringList(ownerHash)).find((item) => item.id === created.id), 201);
    }
  }
  if (pathname === "/api/recurring/process" && method === "POST") {
    return json({ processed: await processDueRecurring(ownerHash) });
  }
  const recurringMatch = pathname.match(/^\/api\/recurring\/(\d+)$/);
  if (recurringMatch) {
    const recurringId = id(recurringMatch[1]);
    const [existing] = await db.select().from(recurringTransactions).where(and(
      eq(recurringTransactions.id, recurringId), eq(recurringTransactions.ownerHash, ownerHash),
    ));
    if (!existing) return json({ error: "Không tìm thấy khoản định kỳ." }, 404);
    if (method === "DELETE") {
      await db.delete(recurringTransactions).where(and(
        eq(recurringTransactions.id, recurringId),
        eq(recurringTransactions.ownerHash, ownerHash),
      ));
      return new Response(null, { status: 204 });
    }
    if (method === "PATCH") {
      const payload = await body(req);
      if (!payload) return json({ error: "Dữ liệu gửi lên phải là JSON." }, 400);
      const type = payload.type ?? existing.type;
      const frequency = payload.frequency ?? existing.frequency;
      if (type !== "income" && type !== "expense") throw new InputError("Loại giao dịch không hợp lệ.");
      if (frequency !== "weekly" && frequency !== "monthly" && frequency !== "yearly") {
        throw new InputError("Chu kỳ không hợp lệ.");
      }
      const walletId = id(payload.wallet_id ?? existing.walletId, "Ví");
      if (!await walletIsOwned(ownerHash, walletId)) return json({ error: "Không tìm thấy ví." }, 400);
      const active = payload.active === undefined ? existing.active : payload.active;
      if (typeof active !== "boolean") throw new InputError("Trạng thái không hợp lệ.");
      await db.update(recurringTransactions).set({
        type,
        amount: amount(payload.amount ?? existing.amount),
        category: text(payload.category ?? existing.category, "Danh mục", 80),
        description: text(payload.description ?? existing.description, "Ghi chú", 240, true),
        walletId,
        frequency,
        nextDate: validDate(payload.next_date ?? existing.nextDate)!,
        active,
      }).where(and(
        eq(recurringTransactions.id, recurringId),
        eq(recurringTransactions.ownerHash, ownerHash),
      ));
      return json((await recurringList(ownerHash)).find((item) => item.id === recurringId));
    }
  }

  if (pathname === "/api/analytics" && method === "GET") {
    return json(await analytics(ownerHash, month(searchParams.get("month") ?? undefined)));
  }

  if (pathname === "/api/export.csv" && method === "GET") {
    const [rows, walletRows] = await Promise.all([
      db.select().from(transactions).where(eq(transactions.ownerHash, ownerHash)),
      db.select({ id: wallets.id, name: wallets.name }).from(wallets).where(eq(wallets.ownerHash, ownerHash)),
    ]);
    const names = new Map(walletRows.map((wallet) => [wallet.id, wallet.name]));
    const lines = [
      ["type", "amount", "category", "date", "description", "wallet"].map(csvEscape).join(","),
      ...rows.sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id).map((row) => [
        row.type, row.amount, row.category, row.date, row.description, names.get(row.walletId) ?? "",
      ].map(csvEscape).join(",")),
    ];
    return new Response(`\uFEFF${lines.join("\r\n")}\r\n`, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="finora-transactions.csv"',
        "Cache-Control": "private, no-store",
      },
    });
  }
  if (pathname === "/api/import.csv" && method === "POST") {
    const raw = await req.arrayBuffer();
    if (raw.byteLength > MAX_IMPORT_BYTES) return json({ error: "Tệp CSV vượt quá giới hạn 1 MB." }, 413);
    let content: string;
    try {
      content = new TextDecoder("utf-8", { fatal: true }).decode(raw).replace(/^\uFEFF/, "");
    } catch {
      throw new InputError("Tệp CSV phải được mã hóa UTF-8.");
    }
    const rows = parseCsv(content);
    const headers = rows.shift()?.map((header) => header.trim());
    const required = ["type", "amount", "category", "date"];
    if (!headers || required.some((header) => !headers.includes(header))) {
      return json({ error: "CSV cần có các cột type, amount, category, date." }, 400);
    }
    if (rows.length > MAX_IMPORT_ROWS) return json({ error: `CSV chỉ được tối đa ${MAX_IMPORT_ROWS} dòng.` }, 400);
    const walletRows = await walletList(ownerHash);
    const defaultId = walletRows.find((wallet) => wallet.is_default)?.id;
    const imports = rows.map((row, index) => {
      if (row.length > headers.length) throw new InputError(`Dòng ${index + 2}: số cột không khớp tiêu đề.`);
      const values = Object.fromEntries(headers.map((header, column) => [header, row[column] ?? ""]));
      if (values.type !== "income" && values.type !== "expense") throw new InputError(`Dòng ${index + 2}: loại giao dịch không hợp lệ.`);
      const wallet = values.wallet
        ? walletRows.find((item) => item.name.toLocaleLowerCase() === values.wallet.trim().toLocaleLowerCase())
        : walletRows.find((item) => item.id === defaultId);
      if (!wallet) throw new InputError(`Dòng ${index + 2}: không tìm thấy ví.`);
      return {
        ownerHash,
        type: values.type as "income" | "expense",
        amount: amount(values.amount),
        category: text(values.category, "Danh mục", 80),
        date: validDate(values.date)!,
        description: text(values.description ?? "", "Ghi chú", 240, true),
        walletId: wallet.id,
      };
    });
    if (imports.length) await db.insert(transactions).values(imports);
    return json({ imported: imports.length }, 201);
  }
  return json({ error: "Không tìm thấy API." }, 404);
}

export default async (req: Request, context: Context) => {
  try {
    return await handleRequest(req, context);
  } catch (error) {
    if (error instanceof InputError) return json({ error: error.message }, 400);
    console.error("Finance API request failed", error);
    return json({ error: "Máy chủ gặp lỗi. Vui lòng thử lại." }, 500);
  }
};

export const config: Config = {
  path: [
    "/api/wallets",
    "/api/wallets/:id",
    "/api/transfers",
    "/api/transfers/:id",
    "/api/budgets",
    "/api/budgets/:id",
    "/api/goals",
    "/api/goals/:id",
    "/api/recurring",
    "/api/recurring/:id",
    "/api/recurring/process",
    "/api/analytics",
    "/api/export.csv",
    "/api/import.csv",
  ],
};
