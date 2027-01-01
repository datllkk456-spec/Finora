import { sql } from "drizzle-orm";
import {
  check,
  doublePrecision,
  index,
  pgTable,
  serial,
  text,
} from "drizzle-orm/pg-core";

export const transactions = pgTable(
  "transactions",
  {
    id: serial().primaryKey(),
    // Hash of the browser's private cookie; each browser only sees its own rows.
    ownerHash: text("owner_hash").notNull(),
    type: text({ enum: ["income", "expense"] }).notNull(),
    amount: doublePrecision().notNull(),
    category: text().notNull(),
    description: text().notNull().default(""),
    date: text().notNull(),
  },
  (table) => [
    index("transactions_owner_hash_idx").on(table.ownerHash),
    check("transactions_type_check", sql`${table.type} IN ('income', 'expense')`),
    check("transactions_amount_check", sql`${table.amount} > 0`),
  ],
);
