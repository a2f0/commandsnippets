-- Login activity, for staff: a row per login from now on (users_login), and
-- where the login that made an account came from (users_user's
-- registration_ip and registration_country). Logins before this are not
-- recorded, and existing accounts keep NULL registration columns. The new
-- users_user columns are nullable and added in place: the Worker still
-- running selects its columns by name, and its inserts leave them NULL.
CREATE TABLE `users_login` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`user_id` integer NOT NULL,
	`created` text NOT NULL,
	`provider` text NOT NULL,
	`signup` integer DEFAULT false NOT NULL,
	`ip` text,
	`country` text,
	`user_agent` text,
	FOREIGN KEY (`user_id`) REFERENCES `users_user`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "users_login_provider_check" CHECK("users_login"."provider" IN ('github', 'google')),
	CONSTRAINT "users_login_ip_length" CHECK(length("users_login"."ip") <= 45),
	CONSTRAINT "users_login_country_length" CHECK(length("users_login"."country") = 2),
	CONSTRAINT "users_login_user_agent_length" CHECK(length("users_login"."user_agent") <= 512)
);
--> statement-breakpoint
CREATE INDEX `users_login_user_id_idx` ON `users_login` (`user_id`,`created`);--> statement-breakpoint
CREATE INDEX `users_login_created_idx` ON `users_login` (`created`);--> statement-breakpoint
ALTER TABLE `users_user` ADD `registration_ip` text;--> statement-breakpoint
ALTER TABLE `users_user` ADD `registration_country` text;