CREATE TABLE "budgets" (
	"id" serial PRIMARY KEY,
	"owner_hash" text NOT NULL,
	"month" text NOT NULL,
	"category" text NOT NULL,
	"amount" double precision NOT NULL,
	"wallet_id" integer,
	CONSTRAINT "budgets_amount_check" CHECK ("amount" > 0)
);
--> statement-breakpoint
CREATE TABLE "recurring_transactions" (
	"id" serial PRIMARY KEY,
	"owner_hash" text NOT NULL,
	"type" text NOT NULL,
	"amount" double precision NOT NULL,
	"category" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"wallet_id" integer NOT NULL,
	"frequency" text NOT NULL,
	"next_date" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	CONSTRAINT "recurring_amount_check" CHECK ("amount" > 0),
	CONSTRAINT "recurring_type_check" CHECK ("type" IN ('income', 'expense')),
	CONSTRAINT "recurring_frequency_check" CHECK ("frequency" IN ('weekly', 'monthly', 'yearly'))
);
--> statement-breakpoint
CREATE TABLE "saving_goals" (
	"id" serial PRIMARY KEY,
	"owner_hash" text NOT NULL,
	"name" text NOT NULL,
	"target_amount" double precision NOT NULL,
	"current_amount" double precision DEFAULT 0 NOT NULL,
	"target_date" text,
	"created_at" text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	CONSTRAINT "saving_goals_target_check" CHECK ("target_amount" > 0),
	CONSTRAINT "saving_goals_current_check" CHECK ("current_amount" >= 0)
);
--> statement-breakpoint
CREATE TABLE "transfers" (
	"id" serial PRIMARY KEY,
	"owner_hash" text NOT NULL,
	"from_wallet_id" integer NOT NULL,
	"to_wallet_id" integer NOT NULL,
	"amount" double precision NOT NULL,
	"date" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"created_at" text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	CONSTRAINT "transfers_amount_check" CHECK ("amount" > 0),
	CONSTRAINT "transfers_wallets_check" CHECK ("from_wallet_id" != "to_wallet_id")
);
--> statement-breakpoint
CREATE TABLE "wallets" (
	"id" serial PRIMARY KEY,
	"owner_hash" text NOT NULL,
	"name" text NOT NULL,
	"currency" text DEFAULT 'VND' NOT NULL,
	"opening_balance" double precision DEFAULT 0 NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	CONSTRAINT "wallets_opening_balance_check" CHECK ("opening_balance" >= 0)
);
--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN "wallet_id" integer;--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN "recurring_id" integer;--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN "recurring_date" text;--> statement-breakpoint
INSERT INTO "wallets" ("owner_hash", "name", "currency", "opening_balance", "is_default")
SELECT DISTINCT "owner_hash", 'Tiền mặt', 'VND', 0, true FROM "transactions";--> statement-breakpoint
UPDATE "transactions" AS t SET "wallet_id" = w."id"
FROM "wallets" AS w
WHERE t."owner_hash" = w."owner_hash" AND w."is_default" = true;--> statement-breakpoint
ALTER TABLE "transactions" ALTER COLUMN "wallet_id" SET NOT NULL;--> statement-breakpoint
CREATE INDEX "budgets_owner_month_idx" ON "budgets" ("owner_hash","month");--> statement-breakpoint
CREATE INDEX "recurring_owner_due_idx" ON "recurring_transactions" ("owner_hash","active","next_date");--> statement-breakpoint
CREATE INDEX "saving_goals_owner_idx" ON "saving_goals" ("owner_hash");--> statement-breakpoint
CREATE INDEX "transactions_wallet_date_idx" ON "transactions" ("wallet_id","date");--> statement-breakpoint
CREATE UNIQUE INDEX "transactions_recurring_occurrence_idx" ON "transactions" ("recurring_id","recurring_date") WHERE "recurring_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "transfers_owner_date_idx" ON "transfers" ("owner_hash","date");--> statement-breakpoint
CREATE INDEX "wallets_owner_hash_idx" ON "wallets" ("owner_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "wallets_one_default_per_owner_idx" ON "wallets" ("owner_hash") WHERE "is_default";--> statement-breakpoint
ALTER TABLE "budgets" ADD CONSTRAINT "budgets_wallet_id_wallets_id_fkey" FOREIGN KEY ("wallet_id") REFERENCES "wallets"("id");--> statement-breakpoint
ALTER TABLE "recurring_transactions" ADD CONSTRAINT "recurring_transactions_wallet_id_wallets_id_fkey" FOREIGN KEY ("wallet_id") REFERENCES "wallets"("id");--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_wallet_id_wallets_id_fkey" FOREIGN KEY ("wallet_id") REFERENCES "wallets"("id");--> statement-breakpoint
ALTER TABLE "transfers" ADD CONSTRAINT "transfers_from_wallet_id_wallets_id_fkey" FOREIGN KEY ("from_wallet_id") REFERENCES "wallets"("id");--> statement-breakpoint
ALTER TABLE "transfers" ADD CONSTRAINT "transfers_to_wallet_id_wallets_id_fkey" FOREIGN KEY ("to_wallet_id") REFERENCES "wallets"("id");