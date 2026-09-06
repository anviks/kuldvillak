CREATE TABLE `finals` (
	`board_id` text PRIMARY KEY NOT NULL,
	`category` text DEFAULT '' NOT NULL,
	`question` text DEFAULT '' NOT NULL,
	`answer` text DEFAULT '' NOT NULL,
	FOREIGN KEY (`board_id`) REFERENCES `boards`(`id`) ON UPDATE no action ON DELETE cascade
);
