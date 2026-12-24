CREATE TABLE "candidate_magic_links" (
	"id" serial PRIMARY KEY NOT NULL,
	"email" varchar(255) NOT NULL,
	"token_hash" varchar(64) NOT NULL,
	"expires_at" timestamp NOT NULL,
	"used_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "candidate_magic_links_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
ALTER TABLE "candidates" ALTER COLUMN "password_hash" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "candidates" ADD COLUMN "auth_provider" varchar(20) DEFAULT 'local' NOT NULL;--> statement-breakpoint
ALTER TABLE "candidates" ADD COLUMN "google_sub" varchar(255);--> statement-breakpoint
CREATE INDEX "candidate_magic_links_email_idx" ON "candidate_magic_links" USING btree ("email");--> statement-breakpoint
ALTER TABLE "candidates" ADD CONSTRAINT "candidates_google_sub_unique" UNIQUE("google_sub");