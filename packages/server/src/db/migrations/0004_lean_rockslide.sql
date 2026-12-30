CREATE TABLE "pod_volumes" (
	"pod_id" uuid NOT NULL,
	"volume_id" uuid NOT NULL,
	"container" text NOT NULL,
	"read_only" boolean DEFAULT false NOT NULL,
	CONSTRAINT "pod_volumes_pod_id_container_pk" PRIMARY KEY("pod_id","container")
);
--> statement-breakpoint
CREATE TABLE "volumes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"folder" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "volumes_folder_unique" UNIQUE("folder")
);
--> statement-breakpoint
ALTER TABLE "pod_volumes" ADD CONSTRAINT "pod_volumes_pod_id_pods_id_fk" FOREIGN KEY ("pod_id") REFERENCES "public"."pods"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pod_volumes" ADD CONSTRAINT "pod_volumes_volume_id_volumes_id_fk" FOREIGN KEY ("volume_id") REFERENCES "public"."volumes"("id") ON DELETE restrict ON UPDATE no action;