CREATE INDEX "alert_matches_job_id_idx" ON "alert_matches" USING btree ("job_id");--> statement-breakpoint
CREATE INDEX "alert_matches_unnotified_idx" ON "alert_matches" USING btree ("matched_at") WHERE "alert_matches"."notified_at" is null;--> statement-breakpoint
CREATE INDEX "alerts_candidate_id_idx" ON "alerts" USING btree ("candidate_id");--> statement-breakpoint
CREATE INDEX "candidates_reset_token_hash_idx" ON "candidates" USING btree ("reset_token_hash");--> statement-breakpoint
CREATE INDEX "candidates_telegram_link_token_idx" ON "candidates" USING btree ("telegram_link_token");--> statement-breakpoint
CREATE INDEX "candidates_telegram_chat_id_idx" ON "candidates" USING btree ("telegram_chat_id");--> statement-breakpoint
CREATE INDEX "candidates_acquisition_source_idx" ON "candidates" USING btree ("acquisition_source");--> statement-breakpoint
CREATE INDEX "jobs_active_recent_idx" ON "jobs" USING btree ("scraped_at" DESC NULLS LAST,"published_at" DESC NULLS LAST) WHERE "jobs"."is_active" = true;--> statement-breakpoint
CREATE INDEX "jobs_source_active_recent_idx" ON "jobs" USING btree ("source_id","scraped_at" DESC NULLS LAST,"published_at" DESC NULLS LAST) WHERE "jobs"."is_active" = true;--> statement-breakpoint
CREATE INDEX "jobs_region_active_idx" ON "jobs" USING btree ("region") WHERE "jobs"."is_active" = true;--> statement-breakpoint
CREATE INDEX "jobs_published_active_idx" ON "jobs" USING btree ("published_at") WHERE "jobs"."is_active" = true;--> statement-breakpoint
CREATE INDEX "jobs_deadline_active_idx" ON "jobs" USING btree ("deadline") WHERE "jobs"."is_active" = true;--> statement-breakpoint
CREATE INDEX "saved_jobs_job_id_idx" ON "saved_jobs" USING btree ("job_id");