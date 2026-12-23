ALTER TABLE "ai_briefings" ADD COLUMN "kind" text;--> statement-breakpoint
ALTER TABLE "ai_briefings" ADD COLUMN "briefing_date" date;--> statement-breakpoint
ALTER TABLE "ai_briefings" ADD COLUMN "provider" text;--> statement-breakpoint
ALTER TABLE "ai_briefings" ADD COLUMN "content" jsonb;--> statement-breakpoint
ALTER TABLE "ai_briefings" ADD COLUMN "context" jsonb;--> statement-breakpoint
CREATE UNIQUE INDEX "ai_briefings_scheduled_unique" ON "ai_briefings" USING btree ("user_id","briefing_date") WHERE "ai_briefings"."kind" = 'scheduled_morning';