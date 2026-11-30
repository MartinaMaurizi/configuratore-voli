CREATE TABLE "offers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"search_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"provider_offer_id" text NOT NULL,
	"total_cents" integer NOT NULL,
	"currency" char(3) NOT NULL,
	"carrier_code" text NOT NULL,
	"carrier_name" text NOT NULL,
	"total_duration_min" integer NOT NULL,
	"stops" integer NOT NULL,
	"score" real NOT NULL,
	"data" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "searches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"provider" text NOT NULL,
	"test_data" boolean DEFAULT false NOT NULL,
	"origin" char(3) NOT NULL,
	"destination" char(3) NOT NULL,
	"depart_date" date NOT NULL,
	"return_date" date,
	"adults" integer NOT NULL,
	"children" integer NOT NULL,
	"cabin" text NOT NULL,
	"max_stops" integer,
	"offer_count" integer DEFAULT 0 NOT NULL,
	"min_price_cents" integer,
	"currency" char(3),
	"duration_ms" integer NOT NULL,
	"error" text
);
--> statement-breakpoint
ALTER TABLE "offers" ADD CONSTRAINT "offers_search_id_searches_id_fk" FOREIGN KEY ("search_id") REFERENCES "public"."searches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "offers_search_idx" ON "offers" USING btree ("search_id","position");--> statement-breakpoint
CREATE INDEX "searches_route_idx" ON "searches" USING btree ("origin","destination","created_at");--> statement-breakpoint
CREATE INDEX "searches_created_idx" ON "searches" USING btree ("created_at");