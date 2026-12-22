CREATE TABLE `sale_counters` (
	`id` char(36) NOT NULL,
	`tenant_id` char(36) NOT NULL,
	`outlet_id` char(36) NOT NULL,
	`date_key` char(8) NOT NULL,
	`last_number` int NOT NULL DEFAULT 0,
	`updated_at` datetime(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
	CONSTRAINT `sale_counters_id` PRIMARY KEY(`id`),
	CONSTRAINT `sale_counters_tenant_outlet_date_unique` UNIQUE(`tenant_id`,`outlet_id`,`date_key`)
);
--> statement-breakpoint
DROP INDEX `sales_tenant_receipt_idx` ON `sales`;--> statement-breakpoint
ALTER TABLE `sales` ADD CONSTRAINT `sales_tenant_outlet_receipt_unique` UNIQUE(`tenant_id`,`outlet_id`,`receipt_number`);--> statement-breakpoint
ALTER TABLE `sale_counters` ADD CONSTRAINT `sale_counters_tenant_id_tenants_id_fk` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `sale_counters` ADD CONSTRAINT `sale_counters_outlet_id_outlets_id_fk` FOREIGN KEY (`outlet_id`) REFERENCES `outlets`(`id`) ON DELETE no action ON UPDATE no action;