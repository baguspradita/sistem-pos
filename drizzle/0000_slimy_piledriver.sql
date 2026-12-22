CREATE TABLE `analytics_events` (
	`id` char(36) NOT NULL,
	`tenant_id` char(36) NOT NULL,
	`event_name` varchar(64) NOT NULL,
	`properties` json,
	`created_at` datetime(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
	CONSTRAINT `analytics_events_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `audit_logs` (
	`id` char(36) NOT NULL,
	`tenant_id` char(36) NOT NULL,
	`actor_id` char(36),
	`actor_name_snapshot` varchar(160) NOT NULL,
	`action` varchar(64) NOT NULL,
	`entity_type` varchar(64) NOT NULL,
	`entity_id` char(36) NOT NULL,
	`before_value` json,
	`after_value` json,
	`created_at` datetime(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
	CONSTRAINT `audit_logs_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `categories` (
	`id` char(36) NOT NULL,
	`tenant_id` char(36) NOT NULL,
	`name` varchar(120) NOT NULL,
	`sort_order` int NOT NULL DEFAULT 0,
	`created_at` datetime(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
	CONSTRAINT `categories_id` PRIMARY KEY(`id`),
	CONSTRAINT `categories_tenant_name_unique` UNIQUE(`tenant_id`,`name`)
);
--> statement-breakpoint
CREATE TABLE `items` (
	`id` char(36) NOT NULL,
	`tenant_id` char(36) NOT NULL,
	`category_id` char(36),
	`unit_id` char(36) NOT NULL,
	`type` enum('barang','jasa') NOT NULL DEFAULT 'barang',
	`name` varchar(200) NOT NULL,
	`sku` varchar(64),
	`barcode` varchar(64),
	`price` bigint NOT NULL,
	`track_stock` boolean NOT NULL DEFAULT false,
	`is_favorite` boolean NOT NULL DEFAULT false,
	`is_active` boolean NOT NULL DEFAULT true,
	`created_at` datetime(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
	`updated_at` datetime(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
	CONSTRAINT `items_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `login_attempts` (
	`id` char(36) NOT NULL,
	`email` varchar(255) NOT NULL,
	`ip_address` varchar(45) NOT NULL,
	`attempts` int NOT NULL DEFAULT 0,
	`locked_until` datetime(3),
	`last_attempt_at` datetime(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
	CONSTRAINT `login_attempts_id` PRIMARY KEY(`id`),
	CONSTRAINT `login_attempts_email_ip_unique` UNIQUE(`email`,`ip_address`)
);
--> statement-breakpoint
CREATE TABLE `outlets` (
	`id` char(36) NOT NULL,
	`tenant_id` char(36) NOT NULL,
	`name` varchar(160) NOT NULL,
	`address` text,
	`phone` varchar(32),
	`is_active` boolean NOT NULL DEFAULT true,
	`created_at` datetime(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
	`updated_at` datetime(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
	CONSTRAINT `outlets_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `payment_methods` (
	`id` char(36) NOT NULL,
	`tenant_id` char(36) NOT NULL,
	`name` varchar(100) NOT NULL,
	`type` enum('cash','non_cash') NOT NULL,
	`is_active` boolean NOT NULL DEFAULT true,
	`requires_reference` boolean NOT NULL DEFAULT false,
	`sort_order` int NOT NULL DEFAULT 0,
	`created_at` datetime(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
	CONSTRAINT `payment_methods_id` PRIMARY KEY(`id`),
	CONSTRAINT `payment_methods_tenant_name_unique` UNIQUE(`tenant_id`,`name`)
);
--> statement-breakpoint
CREATE TABLE `payments` (
	`id` char(36) NOT NULL,
	`tenant_id` char(36) NOT NULL,
	`sale_id` char(36) NOT NULL,
	`payment_method_id` char(36),
	`method_name_snapshot` varchar(100) NOT NULL,
	`method_type` enum('cash','non_cash') NOT NULL,
	`amount` bigint NOT NULL,
	`cash_received` bigint,
	`change_amount` bigint,
	`reference_number` varchar(128),
	`created_at` datetime(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
	CONSTRAINT `payments_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `price_history` (
	`id` char(36) NOT NULL,
	`tenant_id` char(36) NOT NULL,
	`item_id` char(36) NOT NULL,
	`old_price` bigint NOT NULL,
	`new_price` bigint NOT NULL,
	`changed_by` char(36),
	`created_at` datetime(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
	CONSTRAINT `price_history_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `sale_items` (
	`id` char(36) NOT NULL,
	`tenant_id` char(36) NOT NULL,
	`sale_id` char(36) NOT NULL,
	`item_id` char(36),
	`item_name_snapshot` varchar(200) NOT NULL,
	`unit_name_snapshot` varchar(64) NOT NULL,
	`unit_allow_decimal_snapshot` boolean NOT NULL,
	`price_snapshot` bigint NOT NULL,
	`quantity` decimal(12,3) NOT NULL,
	`subtotal` bigint NOT NULL,
	`created_at` datetime(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
	CONSTRAINT `sale_items_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `sales` (
	`id` char(36) NOT NULL,
	`tenant_id` char(36) NOT NULL,
	`outlet_id` char(36) NOT NULL,
	`shift_id` char(36),
	`cashier_id` char(36) NOT NULL,
	`idempotency_key` varchar(64) NOT NULL,
	`receipt_number` varchar(64) NOT NULL,
	`subtotal` bigint NOT NULL,
	`total` bigint NOT NULL,
	`client_total` bigint NOT NULL,
	`has_price_discrepancy` boolean NOT NULL DEFAULT false,
	`status` enum('completed','voided') NOT NULL DEFAULT 'completed',
	`void_reason` text,
	`voided_by` char(36),
	`voided_at` datetime(3),
	`sold_at` datetime(3) NOT NULL,
	`created_at` datetime(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
	CONSTRAINT `sales_id` PRIMARY KEY(`id`),
	CONSTRAINT `sales_tenant_idempotency_unique` UNIQUE(`tenant_id`,`idempotency_key`)
);
--> statement-breakpoint
CREATE TABLE `shifts` (
	`id` char(36) NOT NULL,
	`tenant_id` char(36) NOT NULL,
	`outlet_id` char(36) NOT NULL,
	`cashier_id` char(36) NOT NULL,
	`status` enum('open','closed') NOT NULL DEFAULT 'open',
	`opening_cash` bigint NOT NULL,
	`expected_cash` bigint,
	`actual_cash` bigint,
	`cash_difference` bigint,
	`opened_at` datetime(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
	`closed_at` datetime(3),
	CONSTRAINT `shifts_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `stock_ledger` (
	`id` char(36) NOT NULL,
	`tenant_id` char(36) NOT NULL,
	`outlet_id` char(36) NOT NULL,
	`item_id` char(36) NOT NULL,
	`type` enum('sale','purchase_in','adjustment','void_return') NOT NULL,
	`quantity_delta` decimal(12,3) NOT NULL,
	`quantity_after` decimal(12,3) NOT NULL,
	`reason` text,
	`reference_type` enum('sale','manual','void') NOT NULL,
	`reference_id` char(36),
	`created_by` char(36),
	`created_at` datetime(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
	CONSTRAINT `stock_ledger_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `stock_levels` (
	`id` char(36) NOT NULL,
	`tenant_id` char(36) NOT NULL,
	`outlet_id` char(36) NOT NULL,
	`item_id` char(36) NOT NULL,
	`quantity` decimal(12,3) NOT NULL DEFAULT '0.000',
	`updated_at` datetime(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
	CONSTRAINT `stock_levels_id` PRIMARY KEY(`id`),
	CONSTRAINT `stock_levels_tenant_outlet_item_unique` UNIQUE(`tenant_id`,`outlet_id`,`item_id`)
);
--> statement-breakpoint
CREATE TABLE `tenants` (
	`id` char(36) NOT NULL,
	`name` varchar(160) NOT NULL,
	`business_type` enum('retail','fnb','fashion','service','fresh_goods','other') NOT NULL,
	`timezone` enum('Asia/Jakarta','Asia/Makassar','Asia/Jayapura') NOT NULL DEFAULT 'Asia/Jakarta',
	`currency` varchar(8) NOT NULL DEFAULT 'IDR',
	`phone` varchar(32),
	`address` text,
	`logo_url` varchar(512),
	`receipt_width` int NOT NULL DEFAULT 58,
	`receipt_header` text,
	`receipt_footer` text,
	`module_stock` boolean NOT NULL DEFAULT true,
	`module_shift` boolean NOT NULL DEFAULT true,
	`module_customer` boolean NOT NULL DEFAULT false,
	`module_tax` boolean NOT NULL DEFAULT false,
	`onboarding_completed` boolean NOT NULL DEFAULT false,
	`created_at` datetime(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
	`updated_at` datetime(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
	CONSTRAINT `tenants_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `units` (
	`id` char(36) NOT NULL,
	`tenant_id` char(36) NOT NULL,
	`name` varchar(64) NOT NULL,
	`symbol` varchar(16) NOT NULL,
	`allow_decimal` boolean NOT NULL DEFAULT false,
	`created_at` datetime(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
	CONSTRAINT `units_id` PRIMARY KEY(`id`),
	CONSTRAINT `units_tenant_name_unique` UNIQUE(`tenant_id`,`name`)
);
--> statement-breakpoint
CREATE TABLE `user_outlets` (
	`id` char(36) NOT NULL,
	`tenant_id` char(36) NOT NULL,
	`user_id` char(36) NOT NULL,
	`outlet_id` char(36) NOT NULL,
	`created_at` datetime(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
	CONSTRAINT `user_outlets_id` PRIMARY KEY(`id`),
	CONSTRAINT `user_outlets_tenant_user_outlet_unique` UNIQUE(`tenant_id`,`user_id`,`outlet_id`)
);
--> statement-breakpoint
CREATE TABLE `users` (
	`id` char(36) NOT NULL,
	`tenant_id` char(36) NOT NULL,
	`name` varchar(160) NOT NULL,
	`email` varchar(255) NOT NULL,
	`password_hash` varchar(255) NOT NULL,
	`pin_hash` varchar(255),
	`role` enum('owner','manager','cashier') NOT NULL,
	`is_active` boolean NOT NULL DEFAULT true,
	`created_at` datetime(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
	`updated_at` datetime(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
	CONSTRAINT `users_id` PRIMARY KEY(`id`),
	CONSTRAINT `users_email_unique` UNIQUE(`email`)
);
--> statement-breakpoint
ALTER TABLE `analytics_events` ADD CONSTRAINT `analytics_events_tenant_id_tenants_id_fk` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `audit_logs` ADD CONSTRAINT `audit_logs_tenant_id_tenants_id_fk` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `audit_logs` ADD CONSTRAINT `audit_logs_actor_id_users_id_fk` FOREIGN KEY (`actor_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `categories` ADD CONSTRAINT `categories_tenant_id_tenants_id_fk` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `items` ADD CONSTRAINT `items_tenant_id_tenants_id_fk` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `items` ADD CONSTRAINT `items_category_id_categories_id_fk` FOREIGN KEY (`category_id`) REFERENCES `categories`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `items` ADD CONSTRAINT `items_unit_id_units_id_fk` FOREIGN KEY (`unit_id`) REFERENCES `units`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `outlets` ADD CONSTRAINT `outlets_tenant_id_tenants_id_fk` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `payment_methods` ADD CONSTRAINT `payment_methods_tenant_id_tenants_id_fk` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `payments` ADD CONSTRAINT `payments_tenant_id_tenants_id_fk` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `payments` ADD CONSTRAINT `payments_sale_id_sales_id_fk` FOREIGN KEY (`sale_id`) REFERENCES `sales`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `payments` ADD CONSTRAINT `payments_payment_method_id_payment_methods_id_fk` FOREIGN KEY (`payment_method_id`) REFERENCES `payment_methods`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `price_history` ADD CONSTRAINT `price_history_tenant_id_tenants_id_fk` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `price_history` ADD CONSTRAINT `price_history_item_id_items_id_fk` FOREIGN KEY (`item_id`) REFERENCES `items`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `price_history` ADD CONSTRAINT `price_history_changed_by_users_id_fk` FOREIGN KEY (`changed_by`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `sale_items` ADD CONSTRAINT `sale_items_tenant_id_tenants_id_fk` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `sale_items` ADD CONSTRAINT `sale_items_sale_id_sales_id_fk` FOREIGN KEY (`sale_id`) REFERENCES `sales`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `sale_items` ADD CONSTRAINT `sale_items_item_id_items_id_fk` FOREIGN KEY (`item_id`) REFERENCES `items`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `sales` ADD CONSTRAINT `sales_tenant_id_tenants_id_fk` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `sales` ADD CONSTRAINT `sales_outlet_id_outlets_id_fk` FOREIGN KEY (`outlet_id`) REFERENCES `outlets`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `sales` ADD CONSTRAINT `sales_shift_id_shifts_id_fk` FOREIGN KEY (`shift_id`) REFERENCES `shifts`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `sales` ADD CONSTRAINT `sales_cashier_id_users_id_fk` FOREIGN KEY (`cashier_id`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `sales` ADD CONSTRAINT `sales_voided_by_users_id_fk` FOREIGN KEY (`voided_by`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `shifts` ADD CONSTRAINT `shifts_tenant_id_tenants_id_fk` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `shifts` ADD CONSTRAINT `shifts_outlet_id_outlets_id_fk` FOREIGN KEY (`outlet_id`) REFERENCES `outlets`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `shifts` ADD CONSTRAINT `shifts_cashier_id_users_id_fk` FOREIGN KEY (`cashier_id`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `stock_ledger` ADD CONSTRAINT `stock_ledger_tenant_id_tenants_id_fk` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `stock_ledger` ADD CONSTRAINT `stock_ledger_outlet_id_outlets_id_fk` FOREIGN KEY (`outlet_id`) REFERENCES `outlets`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `stock_ledger` ADD CONSTRAINT `stock_ledger_item_id_items_id_fk` FOREIGN KEY (`item_id`) REFERENCES `items`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `stock_ledger` ADD CONSTRAINT `stock_ledger_created_by_users_id_fk` FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `stock_levels` ADD CONSTRAINT `stock_levels_tenant_id_tenants_id_fk` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `stock_levels` ADD CONSTRAINT `stock_levels_outlet_id_outlets_id_fk` FOREIGN KEY (`outlet_id`) REFERENCES `outlets`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `stock_levels` ADD CONSTRAINT `stock_levels_item_id_items_id_fk` FOREIGN KEY (`item_id`) REFERENCES `items`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `units` ADD CONSTRAINT `units_tenant_id_tenants_id_fk` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `user_outlets` ADD CONSTRAINT `user_outlets_tenant_id_tenants_id_fk` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `user_outlets` ADD CONSTRAINT `user_outlets_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `user_outlets` ADD CONSTRAINT `user_outlets_outlet_id_outlets_id_fk` FOREIGN KEY (`outlet_id`) REFERENCES `outlets`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `users` ADD CONSTRAINT `users_tenant_id_tenants_id_fk` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `analytics_events_tenant_event_created_idx` ON `analytics_events` (`tenant_id`,`event_name`,`created_at`);--> statement-breakpoint
CREATE INDEX `audit_logs_tenant_created_idx` ON `audit_logs` (`tenant_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `audit_logs_tenant_entity_idx` ON `audit_logs` (`tenant_id`,`entity_type`,`entity_id`);--> statement-breakpoint
CREATE INDEX `audit_logs_tenant_actor_idx` ON `audit_logs` (`tenant_id`,`actor_id`);--> statement-breakpoint
CREATE INDEX `categories_tenant_sort_idx` ON `categories` (`tenant_id`,`sort_order`);--> statement-breakpoint
CREATE INDEX `items_tenant_active_idx` ON `items` (`tenant_id`,`is_active`);--> statement-breakpoint
CREATE INDEX `items_tenant_sku_idx` ON `items` (`tenant_id`,`sku`);--> statement-breakpoint
CREATE INDEX `items_tenant_barcode_idx` ON `items` (`tenant_id`,`barcode`);--> statement-breakpoint
CREATE INDEX `items_tenant_category_idx` ON `items` (`tenant_id`,`category_id`);--> statement-breakpoint
CREATE INDEX `items_tenant_name_idx` ON `items` (`tenant_id`,`name`);--> statement-breakpoint
CREATE INDEX `login_attempts_email_idx` ON `login_attempts` (`email`);--> statement-breakpoint
CREATE INDEX `outlets_tenant_active_idx` ON `outlets` (`tenant_id`,`is_active`);--> statement-breakpoint
CREATE INDEX `payment_methods_tenant_active_sort_idx` ON `payment_methods` (`tenant_id`,`is_active`,`sort_order`);--> statement-breakpoint
CREATE INDEX `payments_tenant_sale_idx` ON `payments` (`tenant_id`,`sale_id`);--> statement-breakpoint
CREATE INDEX `payments_tenant_method_type_idx` ON `payments` (`tenant_id`,`method_type`);--> statement-breakpoint
CREATE INDEX `price_history_tenant_item_created_idx` ON `price_history` (`tenant_id`,`item_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `sale_items_tenant_sale_idx` ON `sale_items` (`tenant_id`,`sale_id`);--> statement-breakpoint
CREATE INDEX `sale_items_tenant_item_idx` ON `sale_items` (`tenant_id`,`item_id`);--> statement-breakpoint
CREATE INDEX `sales_tenant_sold_at_idx` ON `sales` (`tenant_id`,`sold_at`);--> statement-breakpoint
CREATE INDEX `sales_tenant_outlet_sold_at_idx` ON `sales` (`tenant_id`,`outlet_id`,`sold_at`);--> statement-breakpoint
CREATE INDEX `sales_tenant_shift_idx` ON `sales` (`tenant_id`,`shift_id`);--> statement-breakpoint
CREATE INDEX `sales_tenant_status_idx` ON `sales` (`tenant_id`,`status`);--> statement-breakpoint
CREATE INDEX `sales_tenant_receipt_idx` ON `sales` (`tenant_id`,`receipt_number`);--> statement-breakpoint
CREATE INDEX `shifts_tenant_cashier_status_idx` ON `shifts` (`tenant_id`,`cashier_id`,`status`);--> statement-breakpoint
CREATE INDEX `shifts_tenant_outlet_opened_idx` ON `shifts` (`tenant_id`,`outlet_id`,`opened_at`);--> statement-breakpoint
CREATE INDEX `stock_ledger_tenant_outlet_item_created_idx` ON `stock_ledger` (`tenant_id`,`outlet_id`,`item_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `stock_ledger_tenant_reference_idx` ON `stock_ledger` (`tenant_id`,`reference_type`,`reference_id`);--> statement-breakpoint
CREATE INDEX `user_outlets_tenant_outlet_idx` ON `user_outlets` (`tenant_id`,`outlet_id`);--> statement-breakpoint
CREATE INDEX `users_tenant_active_idx` ON `users` (`tenant_id`,`is_active`);--> statement-breakpoint
CREATE INDEX `users_tenant_role_idx` ON `users` (`tenant_id`,`role`);