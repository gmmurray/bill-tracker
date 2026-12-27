CREATE TABLE `previous_due_days` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`bill_id` text NOT NULL,
	`due_day_of_month` integer NOT NULL,
	`last_month` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`bill_id`) REFERENCES `bills`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `previous_due_days_user_id_idx` ON `previous_due_days` (`user_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `previous_due_days_bill_id_last_month_unique` ON `previous_due_days` (`bill_id`,`last_month`);