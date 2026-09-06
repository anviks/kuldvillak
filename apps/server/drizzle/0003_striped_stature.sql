ALTER TABLE `boards` ADD `timed` integer DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE `boards` ADD `buzz_seconds` integer DEFAULT 5 NOT NULL;--> statement-breakpoint
ALTER TABLE `boards` ADD `answer_seconds` integer DEFAULT 5 NOT NULL;--> statement-breakpoint
ALTER TABLE `boards` ADD `final_seconds` integer DEFAULT 30 NOT NULL;