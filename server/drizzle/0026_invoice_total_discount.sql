ALTER TABLE "invoices" ADD COLUMN "discount_pct" double precision DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "discount_cents" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "discount_amount_cents" integer DEFAULT 0 NOT NULL;