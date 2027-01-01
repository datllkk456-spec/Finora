import type { Config, Context } from "@netlify/functions";
import { and, eq } from "drizzle-orm";
import { db } from "../../db/index.js";
import { transactions, wallets } from "../../db/schema.js";
import { getOwnerHash } from "../lib/owner.js";
import { mergeSort } from "../lib/sorting.js";

const MAX_ID = 2147483647;
const MAX_AMOUNT = 9_000_000_000_000_000;

const publicColumns = {
  id: transactions.id,
  type: transactions.type,
  amount: transactions.amount,
  category: transactions.category,
  description: transactions.description,
  date: transactions.date,
  wallet_id: transactions.walletId,
};

function json(body: unknown, status = 200) {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
}

async function ensureDefaultWallet(ownerHash: string) {
  const existing = await db
    .select({ id: wallets.id })
    .from(wallets)
    .where(and(eq(wallets.ownerHash, ownerHash), eq(wallets.isDefault, true)));
  if (existing.length) return existing[0].id;
  try {
    const [created] = await db
      .insert(wallets)
      .values({
        ownerHash,
        name: "Tiền mặt",
        currency: "VND",
        openingBalance: 0,
        isDefault: true,
      })
      .returning({ id: wallets.id });
    return created.id;
  } catch (error) {
    const [concurrentDefault] = await db
      .select({ id: wallets.id })
      .from(wallets)
      .where(and(eq(wallets.ownerHash, ownerHash), eq(wallets.isDefault, true)));
    if (concurrentDefault) return concurrentDefault.id;
    throw error;
  }
}

function isValidDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(value);
}

async function listTransactions(ownerHash: string) {
  await ensureDefaultWallet(ownerHash);
  const rows = await db
    .select(publicColumns)
    .from(transactions)
    .where(eq(transactions.ownerHash, ownerHash));
  const walletsById = await db
    .select({ id: wallets.id, name: wallets.name })
    .from(wallets)
    .where(eq(wallets.ownerHash, ownerHash));
  const walletNames = new Map(walletsById.map((wallet) => [wallet.id, wallet.name]));
  return json(
    mergeSort(rows.map((row) => ({
      ...row,
      wallet_name: walletNames.get(row.wallet_id) ?? "Ví",
    })), (a, b) =>
      a.date === b.date ? b.id - a.id : a.date < b.date ? 1 : -1,
    ),
  );
}

async function createTransaction(req: Request, ownerHash: string) {
  const payload = await req.json().catch(() => null);
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    return json({ error: "Dữ liệu gửi lên phải là JSON." }, 400);
  }

  const { type, category, date, description = "" } = payload;
  const amount =
    typeof payload.amount === "number" || typeof payload.amount === "string"
      ? Number(payload.amount)
      : NaN;

  if (Number.isNaN(amount)) {
    return json({ error: "Số tiền phải là một số dương." }, 400);
  }
  if (type !== "income" && type !== "expense") {
    return json({ error: "Loại giao dịch phải là thu nhập hoặc chi tiêu." }, 400);
  }
  if (!Number.isSafeInteger(amount) || amount <= 0 || amount > MAX_AMOUNT) {
    return json({ error: "Số tiền phải là số nguyên dương hợp lệ." }, 400);
  }
  if (typeof category !== "string" || !category.trim() || category.trim().length > 80) {
    return json({ error: "Danh mục phải từ 1 đến 80 ký tự." }, 400);
  }
  if (typeof description !== "string" || description.length > 240) {
    return json({ error: "Ghi chú không được vượt quá 240 ký tự." }, 400);
  }
  if (!isValidDate(date)) {
    return json({ error: "Ngày phải đúng định dạng YYYY-MM-DD." }, 400);
  }

  const defaultWalletId = await ensureDefaultWallet(ownerHash);
  const walletId = payload.wallet_id === undefined
    ? defaultWalletId
    : Number(payload.wallet_id);
  if (!Number.isSafeInteger(walletId) || walletId <= 0) {
    return json({ error: "Ví không hợp lệ." }, 400);
  }
  const walletExists = await db
    .select({ id: wallets.id })
    .from(wallets)
    .where(and(eq(wallets.id, walletId), eq(wallets.ownerHash, ownerHash)));
  if (!walletExists.length) return json({ error: "Không tìm thấy ví." }, 400);

  const [created] = await db
    .insert(transactions)
    .values({
      ownerHash,
      type,
      amount,
      category: category.trim(),
      description: description.trim(),
      date,
      walletId,
    })
    .returning(publicColumns);
  return json(created, 201);
}

async function deleteTransaction(rawId: string, ownerHash: string) {
  const id = /^\d+$/.test(rawId) ? Number(rawId) : NaN;
  const deleted =
    id <= MAX_ID
      ? await db
          .delete(transactions)
          .where(and(eq(transactions.id, id), eq(transactions.ownerHash, ownerHash)))
          .returning({ id: transactions.id })
      : [];
  if (deleted.length === 0) return json({ error: "Không tìm thấy giao dịch." }, 404);
  return new Response(null, { status: 204 });
}

export default async (req: Request, context: Context) => {
  const { id } = context.params;
  try {
    const ownerHash = getOwnerHash(req, context);
    if (!id && req.method === "GET") return await listTransactions(ownerHash);
    if (!id && req.method === "POST") return await createTransaction(req, ownerHash);
    if (id && req.method === "DELETE") return await deleteTransaction(id, ownerHash);
    return json({ error: "Phương thức không được hỗ trợ." }, 405);
  } catch (error) {
    console.error("Transaction request failed", error);
    return json({ error: "Máy chủ gặp lỗi. Vui lòng thử lại." }, 500);
  }
};

export const config: Config = {
  path: ["/api/transactions", "/api/transactions/:id"],
};
