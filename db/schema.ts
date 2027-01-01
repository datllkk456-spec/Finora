import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  doublePrecision,
  index,
  integer,
  pgTable,
  serial,
  text,
  uniqueIndex,
} from "drizzle-orm/pg-core";

export const wallets = pgTable(
  "wallets",
  {
    id: serial().primaryKey(),
    ownerHash: text("owner_hash").notNull(),
    name: text().notNull(),
    currency: text().notNull().default("VND"),
    openingBalance: doublePrecision("opening_balance").notNull().default(0),
    isDefault: boolean("is_default").notNull().default(false),
  },
  (table) => [
    index("wallets_owner_hash_idx").on(table.ownerHash),
    uniqueIndex("wallets_one_default_per_owner_idx")
      .on(table.ownerHash)
      .where(sql`${table.isDefault}`),
    uniqueIndex("wallets_owner_name_idx")
      .on(table.ownerHash, sql`lower(${table.name})`),
    check("wallets_opening_balance_check", sql`${table.openingBalance} >= 0`),
  ],
);

export const transactions = pgTable(
  "transactions",
  {
    id: serial().primaryKey(),
    ownerHash: text("owner_hash").notNull(),
    type: text({ enum: ["income", "expense"] }).notNull(),
    amount: doublePrecision().notNull(),
    category: text().notNull(),
    description: text().notNull().default(""),
    date: text().notNull(),
    walletId: integer("wallet_id").notNull().references(() => wallets.id),
    recurringId: integer("recurring_id"),
    recurringDate: text("recurring_date"),
  },
  (table) => [
    index("transactions_owner_hash_idx").on(table.ownerHash),
    index("transactions_wallet_date_idx").on(table.walletId, table.date),
    uniqueIndex("transactions_recurring_occurrence_idx")
      .on(table.recurringId, table.recurringDate)
      .where(sql`${table.recurringId} IS NOT NULL`),
    check("transactions_type_check", sql`${table.type} IN ('income', 'expense')`),
    check("transactions_amount_check", sql`${table.amount} > 0`),
  ],
);

export const budgets = pgTable(
  "budgets",
  {
    id: serial().primaryKey(),
    ownerHash: text("owner_hash").notNull(),
    month: text().notNull(),
    category: text().notNull(),
    amount: doublePrecision().notNull(),
    walletId: integer("wallet_id").references(() => wallets.id),
  },
  (table) => [
    index("budgets_owner_month_idx").on(table.ownerHash, table.month),
    uniqueIndex("budgets_owner_global_unique_idx")
      .on(table.ownerHash, table.month, sql`lower(${table.category})`)
      .where(sql`${table.walletId} IS NULL`),
    uniqueIndex("budgets_owner_wallet_unique_idx")
      .on(table.ownerHash, table.month, sql`lower(${table.category})`, table.walletId)
      .where(sql`${table.walletId} IS NOT NULL`),
    check("budgets_amount_check", sql`${table.amount} > 0`),
  ],
);

export const savingGoals = pgTable(
  "saving_goals",
  {
    id: serial().primaryKey(),
    ownerHash: text("owner_hash").notNull(),
    name: text().notNull(),
    targetAmount: doublePrecision("target_amount").notNull(),
    currentAmount: doublePrecision("current_amount").notNull().default(0),
    targetDate: text("target_date"),
    createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => [
    index("saving_goals_owner_idx").on(table.ownerHash),
    check("saving_goals_target_check", sql`${table.targetAmount} > 0`),
    check("saving_goals_current_check", sql`${table.currentAmount} >= 0`),
  ],
);

export const recurringTransactions = pgTable(
  "recurring_transactions",
  {
    id: serial().primaryKey(),
    ownerHash: text("owner_hash").notNull(),
    type: text({ enum: ["income", "expense"] }).notNull(),
    amount: doublePrecision().notNull(),
    category: text().notNull(),
    description: text().notNull().default(""),
    walletId: integer("wallet_id").notNull().references(() => wallets.id),
    frequency: text({ enum: ["weekly", "monthly", "yearly"] }).notNull(),
    nextDate: text("next_date").notNull(),
    active: boolean().notNull().default(true),
    createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => [
    index("recurring_owner_due_idx").on(table.ownerHash, table.active, table.nextDate),
    check("recurring_amount_check", sql`${table.amount} > 0`),
    check("recurring_type_check", sql`${table.type} IN ('income', 'expense')`),
    check("recurring_frequency_check", sql`${table.frequency} IN ('weekly', 'monthly', 'yearly')`),
  ],
);

export const transfers = pgTable(
  "transfers",
  {
    id: serial().primaryKey(),
    ownerHash: text("owner_hash").notNull(),
    fromWalletId: integer("from_wallet_id").notNull().references(() => wallets.id),
    toWalletId: integer("to_wallet_id").notNull().references(() => wallets.id),
    amount: doublePrecision().notNull(),
    date: text().notNull(),
    description: text().notNull().default(""),
    createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => [
    index("transfers_owner_date_idx").on(table.ownerHash, table.date),
    check("transfers_amount_check", sql`${table.amount} > 0`),
    check("transfers_wallets_check", sql`${table.fromWalletId} != ${table.toWalletId}`),
  ],
);
