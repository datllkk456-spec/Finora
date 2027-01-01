import { and, eq, lte } from "drizzle-orm";
import { db } from "../../db/index.js";
import { recurringTransactions, transactions } from "../../db/schema.js";

function nextDate(value: string, frequency: string) {
  const current = new Date(`${value}T00:00:00Z`);
  if (frequency === "weekly") current.setUTCDate(current.getUTCDate() + 7);
  else {
    const day = current.getUTCDate();
    current.setUTCDate(1);
    current.setUTCMonth(current.getUTCMonth() + (frequency === "yearly" ? 12 : 1));
    const finalDay = new Date(Date.UTC(
      current.getUTCFullYear(), current.getUTCMonth() + 1, 0,
    )).getUTCDate();
    current.setUTCDate(Math.min(day, finalDay));
  }
  return current.toISOString().slice(0, 10);
}

export async function processDueRecurring(ownerHash?: string) {
  const today = new Date().toISOString().slice(0, 10);
  const dueRules = await db.select().from(recurringTransactions).where(
    ownerHash
      ? and(
        eq(recurringTransactions.ownerHash, ownerHash),
        eq(recurringTransactions.active, true),
        lte(recurringTransactions.nextDate, today),
      )
      : and(
        eq(recurringTransactions.active, true),
        lte(recurringTransactions.nextDate, today),
      ),
  );
  let processed = 0;
  for (const rule of dueRules) {
    let due = rule.nextDate;
    let count = 0;
    while (due <= today && count < 100) {
      const inserted = await db.insert(transactions).values({
        ownerHash: rule.ownerHash,
        type: rule.type,
        amount: rule.amount,
        category: rule.category,
        description: rule.description,
        date: due,
        walletId: rule.walletId,
        recurringId: rule.id,
        recurringDate: due,
      }).onConflictDoNothing().returning({ id: transactions.id });
      processed += inserted.length;
      count += 1;
      due = nextDate(due, rule.frequency);
    }
    await db.update(recurringTransactions).set({ nextDate: due }).where(and(
      eq(recurringTransactions.id, rule.id),
      eq(recurringTransactions.ownerHash, rule.ownerHash),
      eq(recurringTransactions.nextDate, rule.nextDate),
    ));
  }
  return processed;
}
