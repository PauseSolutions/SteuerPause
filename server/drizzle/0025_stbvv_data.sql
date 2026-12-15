CREATE TABLE "stbvv_data" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"tables" jsonb NOT NULL,
	"source" jsonb NOT NULL,
	"paragraph_hashes" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"applied_at" timestamp with time zone DEFAULT now() NOT NULL
);
