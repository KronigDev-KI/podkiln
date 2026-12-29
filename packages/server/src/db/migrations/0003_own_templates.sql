ALTER TABLE "templates" DROP CONSTRAINT "templates_builtin_unique";--> statement-breakpoint
ALTER TABLE "templates" DROP COLUMN "builtin";--> statement-breakpoint
ALTER TABLE "templates" DROP COLUMN "tested";