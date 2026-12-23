ALTER TABLE "candidates" ADD COLUMN "digest_frequency" varchar(20) DEFAULT 'instant' NOT NULL;--> statement-breakpoint
ALTER TABLE "candidates" ADD COLUMN "email_verified_at" timestamp;--> statement-breakpoint
ALTER TABLE "candidates" ADD COLUMN "email_verify_token_hash" varchar(64);--> statement-breakpoint
ALTER TABLE "candidates" ADD COLUMN "email_verify_token_expires_at" timestamp;--> statement-breakpoint
ALTER TABLE "candidates" ADD COLUMN "unsubscribe_token" varchar(64);--> statement-breakpoint
ALTER TABLE "candidates" ADD COLUMN "email_suppressed_at" timestamp;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "dedupe_key" varchar(64);--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "apply_url_key" varchar(64);--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "canonical_job_id" integer;--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_canonical_job_id_jobs_id_fk" FOREIGN KEY ("canonical_job_id") REFERENCES "public"."jobs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "candidates_email_verify_token_idx" ON "candidates" USING btree ("email_verify_token_hash");--> statement-breakpoint
CREATE INDEX "candidates_unsubscribe_token_idx" ON "candidates" USING btree ("unsubscribe_token");--> statement-breakpoint
CREATE INDEX "jobs_dedupe_key_idx" ON "jobs" USING btree ("dedupe_key");--> statement-breakpoint
CREATE INDEX "jobs_apply_url_key_idx" ON "jobs" USING btree ("apply_url_key");--> statement-breakpoint
CREATE INDEX "jobs_canonical_job_id_idx" ON "jobs" USING btree ("canonical_job_id");--> statement-breakpoint
-- Cuentas existentes: se consideran con correo verificado para no cortar sus
-- alertas, y reciben un token de baja estable para los enlaces de los correos.
UPDATE "candidates"
SET "email_verified_at" = "created_at"
WHERE "email_verified_at" IS NULL;--> statement-breakpoint
UPDATE "candidates"
SET "unsubscribe_token" = md5(random()::text || "id"::text || clock_timestamp()::text) || md5(random()::text || "id"::text)
WHERE "unsubscribe_token" IS NULL;