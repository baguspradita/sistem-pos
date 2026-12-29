CREATE INDEX `audit_logs_tenant_action_idx` ON `audit_logs` (`tenant_id`,`action`);--> statement-breakpoint
CREATE INDEX `login_attempts_last_attempt_locked_idx` ON `login_attempts` (`last_attempt_at`,`locked_until`);--> statement-breakpoint
CREATE INDEX `sales_tenant_outlet_status_sold_idx` ON `sales` (`tenant_id`,`outlet_id`,`status`,`sold_at`);--> statement-breakpoint
CREATE INDEX `sales_tenant_shift_status_idx` ON `sales` (`tenant_id`,`shift_id`,`status`);--> statement-breakpoint
CREATE INDEX `stock_ledger_tenant_outlet_created_idx` ON `stock_ledger` (`tenant_id`,`outlet_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `user_sessions_expires_at_idx` ON `user_sessions` (`expires_at`);--> statement-breakpoint
CREATE INDEX `user_sessions_revoked_at_idx` ON `user_sessions` (`revoked_at`);