ALTER TABLE "invoice_items" ADD COLUMN "period" jsonb;--> statement-breakpoint
ALTER TABLE "invoice_services" ADD COLUMN "billing" text DEFAULT 'once' NOT NULL;