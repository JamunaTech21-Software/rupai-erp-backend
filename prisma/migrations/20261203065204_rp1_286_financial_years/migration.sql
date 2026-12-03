-- CreateTable
CREATE TABLE `financial_years` (
    `id` CHAR(26) NOT NULL,
    `code` VARCHAR(9) NOT NULL,
    `name` VARCHAR(60) NOT NULL,
    `start_date` DATE NOT NULL,
    `end_date` DATE NOT NULL,
    `status` VARCHAR(10) NOT NULL DEFAULT 'OPEN',
    `is_current` BOOLEAN NOT NULL DEFAULT false,
    `remarks` TEXT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `created_by` CHAR(26) NOT NULL,
    `updated_at` DATETIME(3) NOT NULL,
    `updated_by` CHAR(26) NOT NULL,
    `deleted_at` DATETIME(3) NULL,
    `deleted_by` CHAR(26) NULL,

    UNIQUE INDEX `financial_years_code_key`(`code`),
    INDEX `financial_years_deleted_at_start_date_idx`(`deleted_at`, `start_date`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- Seed: every financial year already used by the budget records and Budget Settings, with the dates the current
-- rule gives (Year Start Month; "2026-2027" with a January start is Jan 2026 – Dec 2026). The Settings default
-- year (or this calendar year's when Settings were never saved) becomes the current year.
SET @start_month = COALESCE((SELECT `year_start_month` FROM `budget_settings` LIMIT 1), 1);
SET @current_fy = COALESCE(
    (SELECT `default_financial_year` FROM `budget_settings` LIMIT 1),
    CONCAT(YEAR(CURDATE()), '-', YEAR(CURDATE()) + 1)
);

INSERT INTO `financial_years` (`id`, `code`, `name`, `start_date`, `end_date`, `status`, `is_current`, `created_at`, `created_by`, `updated_at`, `updated_by`)
SELECT
    CONCAT('01FY', LPAD(REPLACE(y.`code`, '-', ''), 22, '0')),
    y.`code`,
    CONCAT('FY ', LEFT(y.`code`, 4), '–', RIGHT(y.`code`, 2)),
    y.`start_date`,
    DATE_SUB(DATE_ADD(y.`start_date`, INTERVAL 12 MONTH), INTERVAL 1 DAY),
    'OPEN',
    y.`code` = @current_fy,
    NOW(3), u.`id`, NOW(3), u.`id`
FROM (
    SELECT c.`code`, STR_TO_DATE(CONCAT(LEFT(c.`code`, 4), '-', LPAD(@start_month, 2, '0'), '-01'), '%Y-%m-%d') AS `start_date`
    FROM (
        SELECT `financial_year` AS `code` FROM `budgets`
        UNION SELECT `financial_year` FROM `department_budgets`
        UNION SELECT `financial_year` FROM `budget_allocations`
        UNION SELECT `financial_year` FROM `budget_expenses`
        UNION SELECT `financial_year` FROM `budget_revisions`
        UNION SELECT `financial_year` FROM `budget_transfers`
        UNION SELECT @current_fy COLLATE utf8mb4_unicode_ci
    ) c
    WHERE c.`code` REGEXP '^[0-9]{4}-[0-9]{4}$'
) y
CROSS JOIN (SELECT `id` FROM `users` ORDER BY `created_at`, `id` LIMIT 1) u;
