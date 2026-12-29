ALTER TABLE `audit_logs` ADD `actor_role` varchar(32);--> statement-breakpoint
ALTER TABLE `audit_logs` ADD `ip_address` varchar(64);--> statement-breakpoint
ALTER TABLE `audit_logs` ADD `user_agent` varchar(255);