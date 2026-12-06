-- CreateTable
CREATE TABLE `budget_departments` (
    `id` CHAR(26) NOT NULL,
    `code` VARCHAR(30) NOT NULL,
    `name` VARCHAR(120) NOT NULL,
    `sort_order` INTEGER NOT NULL DEFAULT 0,
    `status` VARCHAR(10) NOT NULL DEFAULT 'ACTIVE',
    `description` TEXT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `created_by` CHAR(26) NOT NULL,
    `updated_at` DATETIME(3) NOT NULL,
    `updated_by` CHAR(26) NOT NULL,
    `deleted_at` DATETIME(3) NULL,
    `deleted_by` CHAR(26) NULL,
    UNIQUE INDEX `budget_departments_code_key`(`code`),
    INDEX `budget_departments_deleted_at_sort_order_idx`(`deleted_at`, `sort_order`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- RP1-305 the six budget departments of the fixed list (RP1-242), same codes, so budget records keep working.
INSERT INTO `budget_departments` (`id`, `code`, `name`, `sort_order`, `status`, `created_at`, `created_by`, `updated_at`, `updated_by`)
SELECT CONCAT('01BD', UPPER(LEFT(MD5(d.`code`), 22))), d.`code`, d.`name`, d.`sort_order`, 'ACTIVE', NOW(3), u.`id`, NOW(3), u.`id`
FROM (
    SELECT 'AGRICULTURE' AS code, 'Agriculture (Field Operations)' AS name, 1 AS sort_order
    UNION ALL SELECT 'FACTORY', 'Factory', 2
    UNION ALL SELECT 'HR_LABOUR', 'HR & Labour', 3
    UNION ALL SELECT 'ENGINEERING', 'Engineering & Maintenance', 4
    UNION ALL SELECT 'ADMINISTRATION', 'Administration', 5
    UNION ALL SELECT 'ESTATE_OPERATIONS', 'Estate Operations', 6
) d
CROSS JOIN (SELECT `id` FROM `users` ORDER BY `created_at`, `id` LIMIT 1) u;
