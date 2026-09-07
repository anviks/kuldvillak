PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_boards` (
	`id` text PRIMARY KEY NOT NULL,
	`title` text NOT NULL,
	`owner_id` text,
	`timed` integer DEFAULT true NOT NULL,
	`buzz_seconds` integer DEFAULT 10 NOT NULL,
	`answer_seconds` integer DEFAULT 10 NOT NULL,
	`final_seconds` integer DEFAULT 60 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
INSERT INTO `__new_boards`("id", "title", "owner_id", "timed", "buzz_seconds", "answer_seconds", "final_seconds", "created_at", "updated_at") SELECT "id", "title", "owner_id", "timed", "buzz_seconds", "answer_seconds", "final_seconds", "created_at", "updated_at" FROM `boards`;--> statement-breakpoint
DROP TABLE `boards`;--> statement-breakpoint
ALTER TABLE `__new_boards` RENAME TO `boards`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `boards_owner_idx` ON `boards` (`owner_id`);