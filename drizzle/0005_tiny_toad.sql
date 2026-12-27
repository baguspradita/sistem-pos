ALTER TABLE `tenants` ADD `plan` enum('single','multi_outlet') DEFAULT 'single' NOT NULL;--> statement-breakpoint
ALTER TABLE `tenants` ADD `max_outlets` int DEFAULT 1 NOT NULL;