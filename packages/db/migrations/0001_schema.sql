CREATE SCHEMA "core";
--> statement-breakpoint
CREATE SCHEMA "agent";
--> statement-breakpoint
CREATE TYPE "core"."channel" AS ENUM('whatsapp', 'instagram', 'web');--> statement-breakpoint
CREATE TYPE "core"."order_status" AS ENUM('pending_payment', 'paid', 'fulfilled', 'cancelled', 'expired');--> statement-breakpoint
CREATE TYPE "core"."payment_status" AS ENUM('pending', 'paid', 'expired', 'cancelled');--> statement-breakpoint
CREATE TABLE "core"."audit_log" (
	"id" uuid PRIMARY KEY NOT NULL,
	"actor" text NOT NULL,
	"action" text NOT NULL,
	"target" text,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "core"."billing_customers" (
	"id" uuid PRIMARY KEY NOT NULL,
	"vendor_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"stripe_customer_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "billing_customers_vendor_id_unique" UNIQUE("vendor_id"),
	CONSTRAINT "billing_customers_stripe_customer_id_unique" UNIQUE("stripe_customer_id")
);
--> statement-breakpoint
CREATE TABLE "core"."categories" (
	"id" uuid PRIMARY KEY NOT NULL,
	"vendor_id" uuid NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"position" smallint DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "categories_vendor_slug" UNIQUE("vendor_id","slug"),
	CONSTRAINT "categories_name_len" CHECK (length("core"."categories"."name") between 1 and 40)
);
--> statement-breakpoint
CREATE TABLE "core"."customer_identities" (
	"vendor_id" uuid NOT NULL,
	"channel" "core"."channel" NOT NULL,
	"external_id" text NOT NULL,
	"customer_id" uuid NOT NULL,
	CONSTRAINT "customer_identities_vendor_id_channel_external_id_pk" PRIMARY KEY("vendor_id","channel","external_id")
);
--> statement-breakpoint
CREATE TABLE "core"."customers" (
	"id" uuid PRIMARY KEY NOT NULL,
	"vendor_id" uuid NOT NULL,
	"display_name" text,
	"phone_e164" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "core"."idempotency_keys" (
	"scope" text NOT NULL,
	"key" text NOT NULL,
	"request_hash" "bytea" NOT NULL,
	"status_code" smallint,
	"response" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "idempotency_keys_scope_key_pk" PRIMARY KEY("scope","key")
);
--> statement-breakpoint
CREATE TABLE "core"."inventory_movements" (
	"id" uuid PRIMARY KEY NOT NULL,
	"variant_id" uuid NOT NULL,
	"delta_on_hand" integer DEFAULT 0 NOT NULL,
	"delta_reserved" integer DEFAULT 0 NOT NULL,
	"reason" text NOT NULL,
	"order_id" uuid,
	"draft_id" uuid,
	"actor" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "core"."order_items" (
	"id" uuid PRIMARY KEY NOT NULL,
	"order_id" uuid NOT NULL,
	"variant_id" uuid NOT NULL,
	"quantity" integer NOT NULL,
	"unit_price_amount" bigint NOT NULL,
	"price_currency" char(3) NOT NULL,
	"title_snapshot" text NOT NULL,
	"options_snapshot" jsonb DEFAULT '{}'::jsonb NOT NULL,
	CONSTRAINT "order_items_quantity_range" CHECK ("core"."order_items"."quantity" between 1 and 50)
);
--> statement-breakpoint
CREATE TABLE "core"."orders" (
	"id" uuid PRIMARY KEY NOT NULL,
	"vendor_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"number" text NOT NULL,
	"public_token" text NOT NULL,
	"channel" "core"."channel" NOT NULL,
	"conversation_ref" text,
	"status" "core"."order_status" DEFAULT 'pending_payment' NOT NULL,
	"attention" text,
	"currency" char(3) NOT NULL,
	"subtotal_amount" bigint NOT NULL,
	"delivery_fee_amount" bigint DEFAULT 0 NOT NULL,
	"discount_amount" bigint DEFAULT 0 NOT NULL,
	"total_amount" bigint NOT NULL,
	"customer_email" text,
	"delivery" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"paid_at" timestamp with time zone,
	"fulfilled_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"cancel_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "orders_public_token_unique" UNIQUE("public_token"),
	CONSTRAINT "orders_vendor_number" UNIQUE("vendor_id","number"),
	CONSTRAINT "orders_currency_format" CHECK ("core"."orders"."currency" ~ '^[A-Z]{3}$'),
	CONSTRAINT "orders_total_positive" CHECK ("core"."orders"."total_amount" > 0)
);
--> statement-breakpoint
CREATE TABLE "core"."outbox" (
	"id" uuid PRIMARY KEY NOT NULL,
	"topic" text NOT NULL,
	"key" text NOT NULL,
	"payload" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"published_at" timestamp with time zone,
	"last_error" text
);
--> statement-breakpoint
CREATE TABLE "core"."password_resets" (
	"id" uuid PRIMARY KEY NOT NULL,
	"account_id" uuid NOT NULL,
	"token_hash" "bytea" NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "password_resets_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "core"."payments" (
	"id" uuid PRIMARY KEY NOT NULL,
	"order_id" uuid NOT NULL,
	"vendor_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"provider_session_id" text NOT NULL,
	"provider_payment_intent_id" text,
	"checkout_url" text NOT NULL,
	"amount" bigint NOT NULL,
	"currency" char(3) NOT NULL,
	"application_fee_amount" bigint DEFAULT 0 NOT NULL,
	"status" "core"."payment_status" DEFAULT 'pending' NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"paid_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payments_provider_session" UNIQUE("provider","provider_session_id"),
	CONSTRAINT "payments_currency_format" CHECK ("core"."payments"."currency" ~ '^[A-Z]{3}$'),
	CONSTRAINT "payments_amount_positive" CHECK ("core"."payments"."amount" > 0)
);
--> statement-breakpoint
CREATE TABLE "core"."plans" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"monthly_price" bigint NOT NULL,
	"currency" char(3) DEFAULT 'USD' NOT NULL,
	"period_prices" jsonb NOT NULL,
	"limits" jsonb NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"sort" smallint NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "core"."product_drafts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"vendor_id" uuid NOT NULL,
	"source" text NOT NULL,
	"image_keys" text[] DEFAULT '{}' NOT NULL,
	"input_text" text,
	"extracted" jsonb,
	"questions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"target_product_id" uuid,
	"status" text DEFAULT 'processing' NOT NULL,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"confirmed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "core"."product_images" (
	"id" uuid PRIMARY KEY NOT NULL,
	"product_id" uuid NOT NULL,
	"storage_key" text NOT NULL,
	"width" integer NOT NULL,
	"height" integer NOT NULL,
	"dominant" text,
	"position" smallint DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "core"."product_variants" (
	"id" uuid PRIMARY KEY NOT NULL,
	"product_id" uuid NOT NULL,
	"sku" text,
	"options" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"price_override" bigint,
	"on_hand" integer DEFAULT 0 NOT NULL,
	"reserved" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "variants_unique_options" UNIQUE("product_id","options"),
	CONSTRAINT "variants_price_override_positive" CHECK ("core"."product_variants"."price_override" is null or "core"."product_variants"."price_override" > 0),
	CONSTRAINT "variants_on_hand_nonneg" CHECK ("core"."product_variants"."on_hand" >= 0),
	CONSTRAINT "variants_reserved_nonneg" CHECK ("core"."product_variants"."reserved" >= 0),
	CONSTRAINT "variants_reserved_le_on_hand" CHECK ("core"."product_variants"."reserved" <= "core"."product_variants"."on_hand")
);
--> statement-breakpoint
CREATE TABLE "core"."products" (
	"id" uuid PRIMARY KEY NOT NULL,
	"vendor_id" uuid NOT NULL,
	"title" text NOT NULL,
	"slug" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"category_id" uuid,
	"price_amount" bigint NOT NULL,
	"price_currency" char(3) DEFAULT 'USD' NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"search" "tsvector" GENERATED ALWAYS AS (to_tsvector('simple', public.unaccent_i(title || ' ' || description))) STORED,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "products_vendor_slug" UNIQUE("vendor_id","slug"),
	CONSTRAINT "products_title_len" CHECK (length("core"."products"."title") between 2 and 120),
	CONSTRAINT "products_currency_format" CHECK ("core"."products"."price_currency" ~ '^[A-Z]{3}$'),
	CONSTRAINT "products_price_positive" CHECK ("core"."products"."price_amount" > 0)
);
--> statement-breakpoint
CREATE TABLE "core"."push_subscriptions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"vendor_id" uuid NOT NULL,
	"endpoint" text NOT NULL,
	"p256dh" text NOT NULL,
	"auth" text NOT NULL,
	"expiration_time" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_error" text,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "push_subscriptions_endpoint_unique" UNIQUE("endpoint")
);
--> statement-breakpoint
CREATE TABLE "core"."stripe_accounts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"vendor_id" uuid NOT NULL,
	"stripe_account_id" text NOT NULL,
	"charges_enabled" boolean DEFAULT false NOT NULL,
	"payouts_enabled" boolean DEFAULT false NOT NULL,
	"details_submitted" boolean DEFAULT false NOT NULL,
	"requirements_due" text[] DEFAULT '{}' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stripe_accounts_vendor_id_unique" UNIQUE("vendor_id"),
	CONSTRAINT "stripe_accounts_stripe_account_id_unique" UNIQUE("stripe_account_id")
);
--> statement-breakpoint
CREATE TABLE "core"."stripe_events" (
	"id" text PRIMARY KEY NOT NULL,
	"type" text NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "core"."subscription_invoices" (
	"id" uuid PRIMARY KEY NOT NULL,
	"vendor_id" uuid NOT NULL,
	"subscription_id" uuid,
	"provider" text NOT NULL,
	"stripe_invoice_id" text NOT NULL,
	"plan_id" text NOT NULL,
	"months" smallint NOT NULL,
	"status" text NOT NULL,
	"subtotal" bigint NOT NULL,
	"amount" bigint NOT NULL,
	"currency" char(3) NOT NULL,
	"hosted_invoice_url" text,
	"invoice_pdf" text,
	"period_start" timestamp with time zone,
	"period_end" timestamp with time zone,
	"paid_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "subscription_invoices_stripe_invoice_id_unique" UNIQUE("stripe_invoice_id"),
	CONSTRAINT "sub_invoices_currency_format" CHECK ("core"."subscription_invoices"."currency" ~ '^[A-Z]{3}$'),
	CONSTRAINT "sub_invoices_months" CHECK ("core"."subscription_invoices"."months" in (1, 3, 12))
);
--> statement-breakpoint
CREATE TABLE "core"."subscriptions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"vendor_id" uuid NOT NULL,
	"plan_id" text NOT NULL,
	"status" text NOT NULL,
	"trial_ends_at" timestamp with time zone,
	"current_period_start" timestamp with time zone NOT NULL,
	"current_period_end" timestamp with time zone NOT NULL,
	"grace_ends_at" timestamp with time zone,
	"stripe_subscription_id" text,
	"billing_months" smallint,
	"cancel_at_period_end" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "subscriptions_vendor_id_unique" UNIQUE("vendor_id"),
	CONSTRAINT "subscriptions_stripe_subscription_id_unique" UNIQUE("stripe_subscription_id"),
	CONSTRAINT "subscriptions_billing_months" CHECK ("core"."subscriptions"."billing_months" is null or "core"."subscriptions"."billing_months" in (1, 3, 12))
);
--> statement-breakpoint
CREATE TABLE "core"."trial_claims" (
	"claim_key" text PRIMARY KEY NOT NULL,
	"vendor_id" uuid NOT NULL,
	"claimed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "core"."usage_counters" (
	"vendor_id" uuid NOT NULL,
	"metric" text NOT NULL,
	"month" date NOT NULL,
	"used" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "usage_counters_vendor_id_metric_month_pk" PRIMARY KEY("vendor_id","metric","month"),
	CONSTRAINT "usage_nonneg" CHECK ("core"."usage_counters"."used" >= 0)
);
--> statement-breakpoint
CREATE TABLE "core"."vendor_accounts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"email" "citext" NOT NULL,
	"password_hash" text NOT NULL,
	"vendor_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_login_at" timestamp with time zone,
	CONSTRAINT "vendor_accounts_email_unique" UNIQUE("email"),
	CONSTRAINT "vendor_accounts_vendor_id_unique" UNIQUE("vendor_id")
);
--> statement-breakpoint
CREATE TABLE "core"."vendor_notifications" (
	"id" uuid PRIMARY KEY NOT NULL,
	"vendor_id" uuid NOT NULL,
	"type" text NOT NULL,
	"data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"dedupe_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"delivered_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "core"."vendor_sessions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"account_id" uuid NOT NULL,
	"vendor_id" uuid,
	"token_hash" "bytea" NOT NULL,
	"device_label" text,
	"step_up_at" timestamp with time zone,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vendor_sessions_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "core"."vendors" (
	"id" uuid PRIMARY KEY NOT NULL,
	"display_name" text NOT NULL,
	"slug" "citext" NOT NULL,
	"contact_phone_e164" text,
	"currency" char(3) DEFAULT 'USD' NOT NULL,
	"locale" text DEFAULT 'en-US' NOT NULL,
	"settings" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vendors_slug_unique" UNIQUE("slug"),
	CONSTRAINT "vendors_display_name_len" CHECK (length("core"."vendors"."display_name") between 2 and 60),
	CONSTRAINT "vendors_slug_format" CHECK ("core"."vendors"."slug"::text ~ '^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$'),
	CONSTRAINT "vendors_currency_format" CHECK ("core"."vendors"."currency" ~ '^[A-Z]{3}$'),
	CONSTRAINT "vendors_phone_format" CHECK ("core"."vendors"."contact_phone_e164" is null or "core"."vendors"."contact_phone_e164" ~ '^\+[1-9][0-9]{7,14}$')
);
--> statement-breakpoint
CREATE TABLE "agent"."chat_sessions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"vendor_id" uuid NOT NULL,
	"conversation_id" uuid NOT NULL,
	"token_hash" "bytea" NOT NULL,
	"ip_hash" "bytea",
	"expires_at" timestamp with time zone NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chat_sessions_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "agent"."conversations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"vendor_id" uuid NOT NULL,
	"channel" text DEFAULT 'web' NOT NULL,
	"role" text NOT NULL,
	"external_user_id" text NOT NULL,
	"customer_id" uuid,
	"customer_label" text,
	"mode" text DEFAULT 'bot' NOT NULL,
	"human_until" timestamp with time zone,
	"vendor_read_at" timestamp with time zone,
	"last_inbound_at" timestamp with time zone,
	"language" text,
	"summary" text DEFAULT '' NOT NULL,
	"state" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "conversations_vendor_channel_user" UNIQUE("vendor_id","channel","external_user_id"),
	CONSTRAINT "conversations_channel" CHECK ("agent"."conversations"."channel" in ('web', 'whatsapp', 'instagram')),
	CONSTRAINT "conversations_role" CHECK ("agent"."conversations"."role" in ('customer', 'vendor')),
	CONSTRAINT "conversations_mode" CHECK ("agent"."conversations"."mode" in ('bot', 'human', 'paused'))
);
--> statement-breakpoint
CREATE TABLE "agent"."llm_calls" (
	"id" uuid PRIMARY KEY NOT NULL,
	"conversation_id" uuid,
	"vendor_id" uuid,
	"purpose" text NOT NULL,
	"model" text NOT NULL,
	"latency_ms" integer,
	"input_tokens" integer,
	"output_tokens" integer,
	"tool_calls" jsonb,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agent"."messages" (
	"id" uuid PRIMARY KEY NOT NULL,
	"conversation_id" uuid NOT NULL,
	"direction" text NOT NULL,
	"author" text NOT NULL,
	"author_label" text,
	"kind" text NOT NULL,
	"text" text,
	"cards" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"quick_replies" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"media_key" text,
	"image_keys" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"quick_reply_id" text,
	"client_message_id" text,
	"status" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "messages_conversation_client_id" UNIQUE("conversation_id","client_message_id"),
	CONSTRAINT "messages_direction" CHECK ("agent"."messages"."direction" in ('in', 'out')),
	CONSTRAINT "messages_author" CHECK ("agent"."messages"."author" in ('customer', 'vendor', 'agent', 'system')),
	CONSTRAINT "messages_kind" CHECK ("agent"."messages"."kind" in ('text', 'audio', 'image', 'order_link', 'system')),
	CONSTRAINT "messages_status" CHECK ("agent"."messages"."status" in ('accepted', 'processed', 'failed'))
);
--> statement-breakpoint
CREATE TABLE "agent"."processed_events" (
	"event_id" uuid PRIMARY KEY NOT NULL,
	"type" text NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agent"."vendor_settings" (
	"vendor_id" uuid PRIMARY KEY NOT NULL,
	"bot_paused" boolean DEFAULT false NOT NULL,
	"bot_paused_until" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "core"."billing_customers" ADD CONSTRAINT "billing_customers_vendor_id_vendors_id_fk" FOREIGN KEY ("vendor_id") REFERENCES "core"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."categories" ADD CONSTRAINT "categories_vendor_id_vendors_id_fk" FOREIGN KEY ("vendor_id") REFERENCES "core"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."customer_identities" ADD CONSTRAINT "customer_identities_vendor_id_vendors_id_fk" FOREIGN KEY ("vendor_id") REFERENCES "core"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."customer_identities" ADD CONSTRAINT "customer_identities_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "core"."customers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."customers" ADD CONSTRAINT "customers_vendor_id_vendors_id_fk" FOREIGN KEY ("vendor_id") REFERENCES "core"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."inventory_movements" ADD CONSTRAINT "inventory_movements_variant_id_product_variants_id_fk" FOREIGN KEY ("variant_id") REFERENCES "core"."product_variants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."order_items" ADD CONSTRAINT "order_items_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "core"."orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."order_items" ADD CONSTRAINT "order_items_variant_id_product_variants_id_fk" FOREIGN KEY ("variant_id") REFERENCES "core"."product_variants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."orders" ADD CONSTRAINT "orders_vendor_id_vendors_id_fk" FOREIGN KEY ("vendor_id") REFERENCES "core"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."orders" ADD CONSTRAINT "orders_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "core"."customers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."password_resets" ADD CONSTRAINT "password_resets_account_id_vendor_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "core"."vendor_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."payments" ADD CONSTRAINT "payments_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "core"."orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."payments" ADD CONSTRAINT "payments_vendor_id_vendors_id_fk" FOREIGN KEY ("vendor_id") REFERENCES "core"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."product_drafts" ADD CONSTRAINT "product_drafts_vendor_id_vendors_id_fk" FOREIGN KEY ("vendor_id") REFERENCES "core"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."product_drafts" ADD CONSTRAINT "product_drafts_target_product_id_products_id_fk" FOREIGN KEY ("target_product_id") REFERENCES "core"."products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."product_images" ADD CONSTRAINT "product_images_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "core"."products"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."product_variants" ADD CONSTRAINT "product_variants_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "core"."products"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."products" ADD CONSTRAINT "products_vendor_id_vendors_id_fk" FOREIGN KEY ("vendor_id") REFERENCES "core"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."products" ADD CONSTRAINT "products_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "core"."categories"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."push_subscriptions" ADD CONSTRAINT "push_subscriptions_vendor_id_vendors_id_fk" FOREIGN KEY ("vendor_id") REFERENCES "core"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."stripe_accounts" ADD CONSTRAINT "stripe_accounts_vendor_id_vendors_id_fk" FOREIGN KEY ("vendor_id") REFERENCES "core"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."subscription_invoices" ADD CONSTRAINT "subscription_invoices_vendor_id_vendors_id_fk" FOREIGN KEY ("vendor_id") REFERENCES "core"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."subscription_invoices" ADD CONSTRAINT "subscription_invoices_subscription_id_subscriptions_id_fk" FOREIGN KEY ("subscription_id") REFERENCES "core"."subscriptions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."subscription_invoices" ADD CONSTRAINT "subscription_invoices_plan_id_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "core"."plans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."subscriptions" ADD CONSTRAINT "subscriptions_vendor_id_vendors_id_fk" FOREIGN KEY ("vendor_id") REFERENCES "core"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."subscriptions" ADD CONSTRAINT "subscriptions_plan_id_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "core"."plans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."trial_claims" ADD CONSTRAINT "trial_claims_vendor_id_vendors_id_fk" FOREIGN KEY ("vendor_id") REFERENCES "core"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."usage_counters" ADD CONSTRAINT "usage_counters_vendor_id_vendors_id_fk" FOREIGN KEY ("vendor_id") REFERENCES "core"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."vendor_accounts" ADD CONSTRAINT "vendor_accounts_vendor_id_vendors_id_fk" FOREIGN KEY ("vendor_id") REFERENCES "core"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."vendor_notifications" ADD CONSTRAINT "vendor_notifications_vendor_id_vendors_id_fk" FOREIGN KEY ("vendor_id") REFERENCES "core"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."vendor_sessions" ADD CONSTRAINT "vendor_sessions_account_id_vendor_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "core"."vendor_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."vendor_sessions" ADD CONSTRAINT "vendor_sessions_vendor_id_vendors_id_fk" FOREIGN KEY ("vendor_id") REFERENCES "core"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent"."chat_sessions" ADD CONSTRAINT "chat_sessions_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "agent"."conversations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent"."messages" ADD CONSTRAINT "messages_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "agent"."conversations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "categories_by_vendor" ON "core"."categories" USING btree ("vendor_id","position");--> statement-breakpoint
CREATE INDEX "inventory_movements_by_variant" ON "core"."inventory_movements" USING btree ("variant_id","created_at");--> statement-breakpoint
CREATE INDEX "orders_vendor_status" ON "core"."orders" USING btree ("vendor_id","status","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "password_resets_by_account" ON "core"."password_resets" USING btree ("account_id");--> statement-breakpoint
CREATE INDEX "payments_by_order" ON "core"."payments" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "payments_pending_expiry" ON "core"."payments" USING btree ("expires_at") WHERE "core"."payments"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "products_by_vendor" ON "core"."products" USING btree ("vendor_id","status");--> statement-breakpoint
CREATE INDEX "products_by_category" ON "core"."products" USING btree ("category_id");--> statement-breakpoint
CREATE INDEX "products_search" ON "core"."products" USING gin ("search");--> statement-breakpoint
CREATE INDEX "products_title_trgm" ON "core"."products" USING gin (public.unaccent_i("title") gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "push_subscriptions_by_vendor" ON "core"."push_subscriptions" USING btree ("vendor_id");--> statement-breakpoint
CREATE INDEX "subscription_invoices_by_vendor" ON "core"."subscription_invoices" USING btree ("vendor_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "subscriptions_expiring" ON "core"."subscriptions" USING btree ("current_period_end") WHERE "core"."subscriptions"."status" in ('trialing', 'active', 'grace');--> statement-breakpoint
CREATE INDEX "vendor_notifications_stream" ON "core"."vendor_notifications" USING btree ("vendor_id","id");--> statement-breakpoint
CREATE INDEX "vendor_notifications_undelivered" ON "core"."vendor_notifications" USING btree ("id") WHERE "core"."vendor_notifications"."delivered_at" is null;--> statement-breakpoint
CREATE INDEX "messages_by_conversation" ON "agent"."messages" USING btree ("conversation_id","id");