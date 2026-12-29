CREATE TYPE "public"."key_scope" AS ENUM('admin', 'app');--> statement-breakpoint
CREATE TYPE "public"."model_role" AS ENUM('text', 'image', 'vae', 'mmproj', 'other');--> statement-breakpoint
CREATE TYPE "public"."pod_state" AS ENUM('stopped', 'queued', 'starting', 'ready', 'stopping', 'error');--> statement-breakpoint
CREATE TYPE "public"."policy" AS ENUM('rule', 'ask', 'replace');--> statement-breakpoint
CREATE TYPE "public"."request_origin" AS ENUM('manual', 'api', 'wake');--> statement-breakpoint
CREATE TYPE "public"."request_state" AS ENUM('waiting', 'needs_confirmation', 'starting', 'ready', 'failed', 'cancelled', 'expired');--> statement-breakpoint
CREATE TABLE "admin" (
	"id" integer PRIMARY KEY NOT NULL,
	"password_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "api_keys" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"hash" text NOT NULL,
	"prefix" text NOT NULL,
	"scope" "key_scope" NOT NULL,
	"app_id" uuid,
	"last_used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "api_keys_hash_unique" UNIQUE("hash")
);
--> statement-breakpoint
CREATE TABLE "app_pods" (
	"app_id" uuid NOT NULL,
	"pod_id" uuid NOT NULL,
	CONSTRAINT "app_pods_app_id_pod_id_pk" PRIMARY KEY("app_id","pod_id")
);
--> statement-breakpoint
CREATE TABLE "apps" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"policy" "policy",
	"wake_on_request" boolean DEFAULT true NOT NULL,
	"default_pod_id" uuid,
	"active_pod_id" uuid,
	"endpoint_hash" text NOT NULL,
	"endpoint_secret" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "apps_slug_unique" UNIQUE("slug"),
	CONSTRAINT "apps_endpoint_hash_unique" UNIQUE("endpoint_hash")
);
--> statement-breakpoint
CREATE TABLE "audit" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"actor" text NOT NULL,
	"action" text NOT NULL,
	"pod_id" uuid,
	"pod_name" text,
	"app_id" uuid,
	"app_name" text,
	"detail" jsonb DEFAULT '{}'::jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "metrics" (
	"at" timestamp with time zone NOT NULL,
	"resolution" integer NOT NULL,
	"data" jsonb NOT NULL,
	CONSTRAINT "metrics_resolution_at_pk" PRIMARY KEY("resolution","at")
);
--> statement-breakpoint
CREATE TABLE "models" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"path" text NOT NULL,
	"size_bytes" bigint NOT NULL,
	"source" text,
	"sha256" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "models_path_unique" UNIQUE("path")
);
--> statement-breakpoint
CREATE TABLE "pod_models" (
	"pod_id" uuid NOT NULL,
	"model_id" uuid NOT NULL,
	"role" "model_role" NOT NULL,
	CONSTRAINT "pod_models_pod_id_role_model_id_pk" PRIMARY KEY("pod_id","role","model_id")
);
--> statement-breakpoint
CREATE TABLE "pods" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"template_id" uuid,
	"spec" jsonb NOT NULL,
	"state" "pod_state" DEFAULT 'stopped' NOT NULL,
	"error" text,
	"container_id" text,
	"address" text,
	"port" integer,
	"protected" boolean DEFAULT false NOT NULL,
	"idle_limit_sec" integer DEFAULT 600 NOT NULL,
	"idle_stop_sec" integer,
	"manual_mb" integer,
	"measured_peak_mb" integer,
	"estimate_mb" integer DEFAULT 0 NOT NULL,
	"started_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pods_port_unique" UNIQUE("port")
);
--> statement-breakpoint
CREATE TABLE "requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"pod_id" uuid NOT NULL,
	"app_id" uuid,
	"origin" "request_origin" NOT NULL,
	"policy" "policy" NOT NULL,
	"state" "request_state" NOT NULL,
	"proposal" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"blockers" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"error" text,
	"expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sessions" (
	"token_hash" text PRIMARY KEY NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "settings" (
	"key" text PRIMARY KEY NOT NULL,
	"value" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "templates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"spec" jsonb NOT NULL,
	"builtin" text,
	"tested" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "templates_builtin_unique" UNIQUE("builtin")
);
--> statement-breakpoint
ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_app_id_apps_id_fk" FOREIGN KEY ("app_id") REFERENCES "public"."apps"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app_pods" ADD CONSTRAINT "app_pods_app_id_apps_id_fk" FOREIGN KEY ("app_id") REFERENCES "public"."apps"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app_pods" ADD CONSTRAINT "app_pods_pod_id_pods_id_fk" FOREIGN KEY ("pod_id") REFERENCES "public"."pods"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "apps" ADD CONSTRAINT "apps_default_pod_id_pods_id_fk" FOREIGN KEY ("default_pod_id") REFERENCES "public"."pods"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "apps" ADD CONSTRAINT "apps_active_pod_id_pods_id_fk" FOREIGN KEY ("active_pod_id") REFERENCES "public"."pods"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pod_models" ADD CONSTRAINT "pod_models_pod_id_pods_id_fk" FOREIGN KEY ("pod_id") REFERENCES "public"."pods"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pod_models" ADD CONSTRAINT "pod_models_model_id_models_id_fk" FOREIGN KEY ("model_id") REFERENCES "public"."models"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pods" ADD CONSTRAINT "pods_template_id_templates_id_fk" FOREIGN KEY ("template_id") REFERENCES "public"."templates"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "requests" ADD CONSTRAINT "requests_pod_id_pods_id_fk" FOREIGN KEY ("pod_id") REFERENCES "public"."pods"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "requests" ADD CONSTRAINT "requests_app_id_apps_id_fk" FOREIGN KEY ("app_id") REFERENCES "public"."apps"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "audit_at_idx" ON "audit" USING btree ("at");--> statement-breakpoint
CREATE INDEX "requests_state_idx" ON "requests" USING btree ("state");