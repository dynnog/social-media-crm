ALTER TABLE "crm_contacts" ADD COLUMN "pipeline_track" text;--> statement-breakpoint
ALTER TABLE "crm_contacts" ADD COLUMN "pipeline_stage" text;--> statement-breakpoint
ALTER TABLE "crm_contacts" ADD COLUMN "next_follow_up_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "crm_contacts" ADD COLUMN "next_follow_up_note" text;--> statement-breakpoint
ALTER TABLE "unified_posts" ADD COLUMN "last_triaged_at" timestamp (3) with time zone;--> statement-breakpoint
CREATE INDEX "crm_contacts_pipeline_idx" ON "crm_contacts" USING btree ("user_id","pipeline_track","created_at","id");--> statement-breakpoint
CREATE INDEX "crm_contacts_follow_up_idx" ON "crm_contacts" USING btree ("user_id","next_follow_up_at","id");--> statement-breakpoint
CREATE INDEX "unified_comments_own_idx" ON "unified_comments" USING btree ("post_id") WHERE "unified_comments"."is_own";