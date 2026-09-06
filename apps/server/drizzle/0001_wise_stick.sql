DROP INDEX `categories_board_idx`;--> statement-breakpoint
ALTER TABLE `categories` ADD `round` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE INDEX `categories_board_idx` ON `categories` (`board_id`,`round`,`position`);