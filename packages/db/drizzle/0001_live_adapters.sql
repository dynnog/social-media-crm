CREATE TYPE "public"."oauth_provider" AS ENUM('meta', 'threads', 'x');--> statement-breakpoint
CREATE TYPE "public"."reply_status" AS ENUM('pending', 'sent_upstream', 'completed', 'failed');--> statement-breakpoint
CREATE TYPE "public"."sync_status" AS ENUM('ok', 'budget_limited', 'rate_limited', 'auth_expired', 'failed');--> statement-breakpoint
CREATE TABLE "api_usage_ledger" (
	"user_id" uuid NOT NULL,
	"platform" "platform" NOT NULL,
	"usage_date" date NOT NULL,
	"reads" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "api_usage_ledger_user_id_platform_usage_date_pk" PRIMARY KEY("user_id","platform","usage_date")
);
--> statement-breakpoint
CREATE TABLE "oauth_states" (
	"state_hash" text PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"provider" "oauth_provider" NOT NULL,
	"encrypted_code_verifier" text NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "reply_outbox" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"idempotency_key" text NOT NULL,
	"connected_account_id" uuid NOT NULL,
	"post_id" uuid NOT NULL,
	"parent_comment_id" uuid,
	"body" text NOT NULL,
	"status" "reply_status" DEFAULT 'pending' NOT NULL,
	"platform_comment_id" text,
	"reply" jsonb,
	"error_code" text,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reply_outbox_user_key_unique" UNIQUE("user_id","idempotency_key")
);
--> statement-breakpoint
CREATE TABLE "sync_states" (
	"connected_account_id" uuid PRIMARY KEY NOT NULL,
	"last_synced_at" timestamp (3) with time zone NOT NULL,
	"status" "sync_status" NOT NULL,
	"error_code" text,
	"newest_post_ids" jsonb DEFAULT '{}'::jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "api_usage_ledger" ADD CONSTRAINT "api_usage_ledger_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_states" ADD CONSTRAINT "oauth_states_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reply_outbox" ADD CONSTRAINT "reply_outbox_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reply_outbox" ADD CONSTRAINT "reply_outbox_connected_account_id_connected_accounts_id_fk" FOREIGN KEY ("connected_account_id") REFERENCES "public"."connected_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reply_outbox" ADD CONSTRAINT "reply_outbox_post_id_unified_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."unified_posts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sync_states" ADD CONSTRAINT "sync_states_connected_account_id_connected_accounts_id_fk" FOREIGN KEY ("connected_account_id") REFERENCES "public"."connected_accounts"("id") ON DELETE cascade ON UPDATE no action;