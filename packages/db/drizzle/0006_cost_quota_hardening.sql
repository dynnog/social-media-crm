CREATE TABLE "platform_profile_cache" (
	"platform" "platform" NOT NULL,
	"platform_user_id" text NOT NULL,
	"handle" text NOT NULL,
	"display_name" text NOT NULL,
	"avatar_url" text,
	"fetched_at" timestamp (3) with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "usage_ledger" (
	"user_id" uuid NOT NULL,
	"meter" text NOT NULL,
	"scope" text DEFAULT '' NOT NULL,
	"period" text NOT NULL,
	"used" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "usage_ledger_user_id_meter_scope_period_pk" PRIMARY KEY("user_id","meter","scope","period")
);
--> statement-breakpoint
ALTER TABLE "usage_ledger" ADD CONSTRAINT "usage_ledger_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "platform_profile_cache_user_unique" ON "platform_profile_cache" USING btree ("platform","platform_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "platform_profile_cache_handle_unique" ON "platform_profile_cache" USING btree ("platform","handle");