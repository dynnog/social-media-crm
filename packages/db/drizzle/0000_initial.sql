CREATE TYPE "public"."account_status" AS ENUM('active', 'expired', 'revoked');--> statement-breakpoint
CREATE TYPE "public"."feed_source_type" AS ENUM('owned', 'mention', 'watchlist');--> statement-breakpoint
CREATE TYPE "public"."media_type" AS ENUM('text', 'image', 'carousel', 'video', 'short', 'livestream');--> statement-breakpoint
CREATE TYPE "public"."platform" AS ENUM('instagram', 'facebook', 'threads', 'x', 'youtube', 'twitch');--> statement-breakpoint
CREATE TYPE "public"."reply_capability" AS ENUM('inline_api', 'deep_link_only');--> statement-breakpoint
CREATE TABLE "ai_briefings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"period_start" timestamp (3) with time zone NOT NULL,
	"period_end" timestamp (3) with time zone NOT NULL,
	"summary" text NOT NULL,
	"highlights" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"model" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "connected_accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"platform" "platform" NOT NULL,
	"platform_account_id" text NOT NULL,
	"handle" text NOT NULL,
	"display_name" text NOT NULL,
	"status" "account_status" DEFAULT 'active' NOT NULL,
	"encrypted_access_token" text,
	"encrypted_refresh_token" text,
	"token_expires_at" timestamp (3) with time zone,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "connected_accounts_platform_account_unique" UNIQUE("platform","platform_account_id"),
	CONSTRAINT "connected_accounts_id_platform_unique" UNIQUE("id","platform")
);
--> statement-breakpoint
CREATE TABLE "crm_contact_handles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"contact_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"platform" "platform" NOT NULL,
	"handle" text NOT NULL,
	CONSTRAINT "crm_contact_handles_user_handle_unique" UNIQUE("user_id","platform","handle")
);
--> statement-breakpoint
CREATE TABLE "crm_contacts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"display_name" text NOT NULL,
	"notes" text DEFAULT '' NOT NULL,
	"tags" text[] DEFAULT '{}' NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "crm_contacts_id_user_unique" UNIQUE("id","user_id")
);
--> statement-breakpoint
CREATE TABLE "metric_snapshots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"connected_account_id" uuid NOT NULL,
	"post_id" uuid,
	"captured_at" timestamp (3) with time zone NOT NULL,
	"likes" bigint,
	"comments" bigint,
	"shares" bigint,
	"views" bigint,
	"followers" bigint,
	CONSTRAINT "metric_snapshots_capture_unique" UNIQUE NULLS NOT DISTINCT("connected_account_id","post_id","captured_at")
);
--> statement-breakpoint
CREATE TABLE "unified_comments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"post_id" uuid NOT NULL,
	"parent_comment_id" uuid,
	"platform_comment_id" text NOT NULL,
	"body" text NOT NULL,
	"author_handle" text NOT NULL,
	"author_display_name" text NOT NULL,
	"is_own" boolean DEFAULT false NOT NULL,
	"published_at" timestamp (3) with time zone NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "unified_comments_id_post_unique" UNIQUE("id","post_id"),
	CONSTRAINT "unified_comments_post_comment_unique" UNIQUE("post_id","platform_comment_id")
);
--> statement-breakpoint
CREATE TABLE "unified_posts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"connected_account_id" uuid NOT NULL,
	"platform" "platform" NOT NULL,
	"platform_post_id" text NOT NULL,
	"feed_source_type" "feed_source_type" NOT NULL,
	"reply_capability" "reply_capability" NOT NULL,
	"external_url" text NOT NULL,
	"media_type" "media_type" NOT NULL,
	"media_urls" text[] DEFAULT '{}' NOT NULL,
	"title" text,
	"body" text NOT NULL,
	"author_handle" text NOT NULL,
	"author_display_name" text NOT NULL,
	"published_at" timestamp (3) with time zone NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "unified_posts_account_post_unique" UNIQUE("connected_account_id","platform_post_id")
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email" text NOT NULL,
	"display_name" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_email_unique" UNIQUE("email")
);
--> statement-breakpoint
ALTER TABLE "ai_briefings" ADD CONSTRAINT "ai_briefings_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connected_accounts" ADD CONSTRAINT "connected_accounts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "crm_contact_handles" ADD CONSTRAINT "crm_contact_handles_contact_fk" FOREIGN KEY ("contact_id","user_id") REFERENCES "public"."crm_contacts"("id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "crm_contacts" ADD CONSTRAINT "crm_contacts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "metric_snapshots" ADD CONSTRAINT "metric_snapshots_connected_account_id_connected_accounts_id_fk" FOREIGN KEY ("connected_account_id") REFERENCES "public"."connected_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "metric_snapshots" ADD CONSTRAINT "metric_snapshots_post_id_unified_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."unified_posts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "unified_comments" ADD CONSTRAINT "unified_comments_post_id_unified_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."unified_posts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "unified_comments" ADD CONSTRAINT "unified_comments_parent_fk" FOREIGN KEY ("parent_comment_id","post_id") REFERENCES "public"."unified_comments"("id","post_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "unified_posts" ADD CONSTRAINT "unified_posts_account_fk" FOREIGN KEY ("connected_account_id","platform") REFERENCES "public"."connected_accounts"("id","platform") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ai_briefings_user_created_idx" ON "ai_briefings" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "connected_accounts_user_platform_idx" ON "connected_accounts" USING btree ("user_id","platform");--> statement-breakpoint
CREATE INDEX "crm_contact_handles_contact_idx" ON "crm_contact_handles" USING btree ("contact_id");--> statement-breakpoint
CREATE INDEX "crm_contacts_user_created_idx" ON "crm_contacts" USING btree ("user_id","created_at","id");--> statement-breakpoint
CREATE INDEX "metric_snapshots_post_idx" ON "metric_snapshots" USING btree ("post_id","captured_at");--> statement-breakpoint
CREATE INDEX "unified_comments_thread_idx" ON "unified_comments" USING btree ("post_id","published_at","id");--> statement-breakpoint
CREATE INDEX "unified_comments_parent_idx" ON "unified_comments" USING btree ("parent_comment_id");--> statement-breakpoint
CREATE INDEX "unified_posts_feed_idx" ON "unified_posts" USING btree ("published_at","id");--> statement-breakpoint
CREATE INDEX "unified_posts_account_feed_idx" ON "unified_posts" USING btree ("connected_account_id","published_at","id");