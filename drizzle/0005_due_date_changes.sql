CREATE TABLE `due_date_changes` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`bill_id` text NOT NULL,
	`cycle_due_date` text NOT NULL,
	`new_due_date` text NOT NULL,
	`reason` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`bill_id`) REFERENCES `bills`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `due_date_changes_user_id_idx` ON `due_date_changes` (`user_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `due_date_changes_bill_id_cycle_due_date_unique` ON `due_date_changes` (`bill_id`,`cycle_due_date`);