CREATE TABLE "transactions" (
	"id" serial PRIMARY KEY,
	"owner_hash" text NOT NULL,
	"type" text NOT NULL,
	"amount" double precision NOT NULL,
	"category" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"date" text NOT NULL,
	CONSTRAINT "transactions_type_check" CHECK ("type" IN ('income', 'expense')),
	CONSTRAINT "transactions_amount_check" CHECK ("amount" > 0)
);
--> statement-breakpoint
CREATE INDEX "transactions_owner_hash_idx" ON "transactions" ("owner_hash");