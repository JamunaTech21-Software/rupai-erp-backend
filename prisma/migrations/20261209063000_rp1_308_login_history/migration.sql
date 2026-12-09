-- AlterTable
ALTER TABLE `refresh_tokens` ADD COLUMN `session_id` CHAR(26) NULL;

-- CreateTable
CREATE TABLE `login_history` (
    `id` CHAR(26) NOT NULL,
    `user_id` CHAR(26) NULL,
    `username` VARCHAR(191) NOT NULL,
    `result` VARCHAR(10) NOT NULL,
    `failure_reason` VARCHAR(30) NULL,
    `ip` VARCHAR(45) NULL,
    `user_agent` VARCHAR(500) NULL,
    `browser` VARCHAR(60) NULL,
    `os` VARCHAR(60) NULL,
    `device_type` VARCHAR(10) NOT NULL DEFAULT 'OTHER',
    `login_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `session_ends_at` DATETIME(3) NULL,
    `last_activity_at` DATETIME(3) NULL,
    `ended_at` DATETIME(3) NULL,
    `ended_by` VARCHAR(10) NULL,
    `ended_by_user` CHAR(26) NULL,

    INDEX `login_history_login_at_idx`(`login_at`),
    INDEX `login_history_user_id_login_at_idx`(`user_id`, `login_at`),
    INDEX `login_history_result_login_at_idx`(`result`, `login_at`),
    INDEX `login_history_ended_at_result_idx`(`ended_at`, `result`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE INDEX `refresh_tokens_session_id_idx` ON `refresh_tokens`(`session_id`);

-- AddForeignKey
ALTER TABLE `login_history` ADD CONSTRAINT `login_history_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

