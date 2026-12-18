ALTER TABLE "invoice_items" ALTER COLUMN "discount_pct" SET DATA TYPE numeric(7, 3);--> statement-breakpoint
ALTER TABLE "invoice_items" ALTER COLUMN "tax_rate" SET DATA TYPE numeric(7, 3);--> statement-breakpoint
ALTER TABLE "invoice_items" ALTER COLUMN "tax_rate" SET DEFAULT 19;--> statement-breakpoint
ALTER TABLE "invoice_services" ALTER COLUMN "tax_rate" SET DATA TYPE numeric(7, 3);--> statement-breakpoint
ALTER TABLE "invoice_services" ALTER COLUMN "tax_rate" SET DEFAULT 19;--> statement-breakpoint
ALTER TABLE "invoice_templates" ALTER COLUMN "discount_pct" SET DATA TYPE numeric(7, 3);--> statement-breakpoint
ALTER TABLE "invoices" ALTER COLUMN "discount_pct" SET DATA TYPE numeric(7, 3);