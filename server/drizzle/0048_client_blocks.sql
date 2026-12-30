CREATE TABLE "client_blocks" (
	"role" text NOT NULL,
	"client_id" uuid NOT NULL,
	CONSTRAINT "client_blocks_role_client_id_pk" PRIMARY KEY("role","client_id")
);
--> statement-breakpoint
ALTER TABLE "client_blocks" ADD CONSTRAINT "client_blocks_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;