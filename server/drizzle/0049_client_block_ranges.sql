CREATE TABLE "client_block_ranges" (
	"role" text NOT NULL,
	"from_nr" bigint NOT NULL,
	"to_nr" bigint NOT NULL,
	CONSTRAINT "client_block_ranges_role_from_nr_to_nr_pk" PRIMARY KEY("role","from_nr","to_nr")
);
