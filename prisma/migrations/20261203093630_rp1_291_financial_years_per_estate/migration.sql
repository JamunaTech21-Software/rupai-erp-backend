-- RP1-291 financial years per estate. The six budget tables link on (estate, year) instead of year alone. Each
-- existing year is kept for the first estate (same id, so its history stays) and copied to every other estate with
-- the same dates, status and current flag.

-- DropForeignKey
ALTER TABLE `budget_allocations` DROP FOREIGN KEY `budget_allocations_financial_year_fkey`;
ALTER TABLE `budget_expenses` DROP FOREIGN KEY `budget_expenses_financial_year_fkey`;
ALTER TABLE `budget_revisions` DROP FOREIGN KEY `budget_revisions_financial_year_fkey`;
ALTER TABLE `budget_transfers` DROP FOREIGN KEY `budget_transfers_financial_year_fkey`;
ALTER TABLE `budgets` DROP FOREIGN KEY `budgets_financial_year_fkey`;
ALTER TABLE `department_budgets` DROP FOREIGN KEY `department_budgets_financial_year_fkey`;

-- DropIndex
DROP INDEX `budget_allocations_financial_year_fkey` ON `budget_allocations`;
DROP INDEX `budget_expenses_financial_year_fkey` ON `budget_expenses`;
DROP INDEX `budget_revisions_financial_year_fkey` ON `budget_revisions`;
DROP INDEX `budget_transfers_financial_year_fkey` ON `budget_transfers`;
DROP INDEX `budgets_financial_year_fkey` ON `budgets`;
DROP INDEX `department_budgets_financial_year_fkey` ON `department_budgets`;
DROP INDEX `financial_years_code_key` ON `financial_years`;

-- The estate column, filled before it becomes required.
ALTER TABLE `financial_years` ADD COLUMN `estate_id` CHAR(26) NULL AFTER `id`;

SET @first_estate = (SELECT `id` FROM `estates` ORDER BY `created_at`, `id` LIMIT 1);

INSERT INTO `financial_years` (`id`, `estate_id`, `code`, `name`, `start_date`, `end_date`, `status`, `is_current`, `remarks`, `created_at`, `created_by`, `updated_at`, `updated_by`, `deleted_at`, `deleted_by`)
SELECT
    CONCAT('01FE', UPPER(LEFT(MD5(CONCAT(e.`id`, '|', y.`code`)), 22))),
    e.`id`, y.`code`, y.`name`, y.`start_date`, y.`end_date`, y.`status`, y.`is_current`, y.`remarks`,
    NOW(3), y.`created_by`, NOW(3), y.`updated_by`, y.`deleted_at`, y.`deleted_by`
FROM `financial_years` y
CROSS JOIN `estates` e
WHERE y.`estate_id` IS NULL AND e.`id` <> @first_estate;

UPDATE `financial_years` SET `estate_id` = @first_estate WHERE `estate_id` IS NULL;

-- Safety: an (estate, year) pair a budget record uses that is still missing gets the year's dates from another
-- estate, so the links below cannot fail.
INSERT INTO `financial_years` (`id`, `estate_id`, `code`, `name`, `start_date`, `end_date`, `status`, `is_current`, `created_at`, `created_by`, `updated_at`, `updated_by`)
SELECT
    CONCAT('01FE', UPPER(LEFT(MD5(CONCAT(p.`estate_id`, '|', p.`code`)), 22))),
    p.`estate_id`, p.`code`, y.`name`, y.`start_date`, y.`end_date`, 'OPEN', false, NOW(3), y.`created_by`, NOW(3), y.`updated_by`
FROM (
    SELECT `estate_id`, `financial_year` AS `code` FROM `budgets`
    UNION SELECT `estate_id`, `financial_year` FROM `department_budgets`
    UNION SELECT `estate_id`, `financial_year` FROM `budget_allocations`
    UNION SELECT `estate_id`, `financial_year` FROM `budget_expenses`
    UNION SELECT `estate_id`, `financial_year` FROM `budget_revisions`
    UNION SELECT `estate_id`, `financial_year` FROM `budget_transfers`
) p
JOIN (SELECT `code`, MIN(`id`) AS `id` FROM `financial_years` GROUP BY `code`) pick ON pick.`code` = p.`code`
JOIN `financial_years` y ON y.`id` = pick.`id`
WHERE NOT EXISTS (
    SELECT 1 FROM `financial_years` f WHERE f.`estate_id` = p.`estate_id` AND f.`code` = p.`code`
);

ALTER TABLE `financial_years` MODIFY `estate_id` CHAR(26) NOT NULL;

-- CreateIndex
CREATE UNIQUE INDEX `financial_years_estate_id_code_key` ON `financial_years`(`estate_id`, `code`);

-- AddForeignKey
ALTER TABLE `financial_years` ADD CONSTRAINT `financial_years_estate_id_fkey` FOREIGN KEY (`estate_id`) REFERENCES `estates`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `budgets` ADD CONSTRAINT `budgets_estate_id_financial_year_fkey` FOREIGN KEY (`estate_id`, `financial_year`) REFERENCES `financial_years`(`estate_id`, `code`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `department_budgets` ADD CONSTRAINT `department_budgets_estate_id_financial_year_fkey` FOREIGN KEY (`estate_id`, `financial_year`) REFERENCES `financial_years`(`estate_id`, `code`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `budget_allocations` ADD CONSTRAINT `budget_allocations_estate_id_financial_year_fkey` FOREIGN KEY (`estate_id`, `financial_year`) REFERENCES `financial_years`(`estate_id`, `code`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `budget_expenses` ADD CONSTRAINT `budget_expenses_estate_id_financial_year_fkey` FOREIGN KEY (`estate_id`, `financial_year`) REFERENCES `financial_years`(`estate_id`, `code`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `budget_revisions` ADD CONSTRAINT `budget_revisions_estate_id_financial_year_fkey` FOREIGN KEY (`estate_id`, `financial_year`) REFERENCES `financial_years`(`estate_id`, `code`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `budget_transfers` ADD CONSTRAINT `budget_transfers_estate_id_financial_year_fkey` FOREIGN KEY (`estate_id`, `financial_year`) REFERENCES `financial_years`(`estate_id`, `code`) ON DELETE RESTRICT ON UPDATE RESTRICT;
