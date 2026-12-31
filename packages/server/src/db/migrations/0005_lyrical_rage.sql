CREATE TABLE "registries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"host" text NOT NULL,
	"username" text NOT NULL,
	"password" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "registries_host_unique" UNIQUE("host")
);
--> statement-breakpoint
ALTER TABLE "pod_volumes" DROP CONSTRAINT "pod_volumes_pod_id_container_pk";--> statement-breakpoint
ALTER TABLE "pod_volumes" ADD COLUMN "sidecar" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "pod_volumes" ADD CONSTRAINT "pod_volumes_pod_id_sidecar_container_pk" PRIMARY KEY("pod_id","sidecar","container");--> statement-breakpoint
ALTER TABLE "pods" ADD COLUMN "auto_start" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "pods" ADD COLUMN "wanted" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "pods" ADD COLUMN "wake_on_visit" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "pods" ADD COLUMN "open_access" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- Pods that run through the update are running on purpose.
UPDATE "pods" SET "wanted" = true WHERE "state" IN ('starting', 'ready');
