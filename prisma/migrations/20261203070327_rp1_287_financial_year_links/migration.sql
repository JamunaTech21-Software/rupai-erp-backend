-- Safety: any year a budget record uses that the master does not hold yet (data written between the two
-- migrations) is added with the Year Start Month rule, so the links below cannot fail.
SET @start_month = COALESCE((SELECT `year_start_month` FROM `budget_settings` LIMIT 1), 1);

INSERT INTO `financial_years` (`id`, `code`, `name`, `start_date`, `end_date`, `status`, `is_current`, `created_at`, `created_by`, `updated_at`, `updated_by`)
SELECT
    CONCAT('01FY', LPAD(REPLACE(y.`code`, '-', ''), 22, '0')),
    y.`code`,
    CONCAT('FY ', LEFT(y.`code`, 4), '–', RIGHT(y.`code`, 2)),
    y.`start_date`,
    DATE_SUB(DATE_ADD(y.`start_date`, INTERVAL 12 MONTH), INTERVAL 1 DAY),
    'OPEN', false, NOW(3), u.`id`, NOW(3), u.`id`
FROM (
    SELECT c.`code`, STR_TO_DATE(CONCAT(LEFT(c.`code`, 4), '-', LPAD(@start_month, 2, '0'), '-01'), '%Y-%m-%d') AS `start_date`
    FROM (
        SELECT `financial_year` AS `code` FROM `budgets`
        UNION SELECT `financial_year` FROM `department_budgets`
        UNION SELECT `financial_year` FROM `budget_allocations`
        UNION SELECT `financial_year` FROM `budget_expenses`
        UNION SELECT `financial_year` FROM `budget_revisions`
        UNION SELECT `financial_year` FROM `budget_transfers`
    ) c
    WHERE c.`code` NOT IN (SELECT `code` FROM `financial_years`)
) y
CROSS JOIN (SELECT `id` FROM `users` ORDER BY `created_at`, `id` LIMIT 1) u;

-- AddForeignKey
ALTER TABLE `budgets` ADD CONSTRAINT `budgets_financial_year_fkey` FOREIGN KEY (`financial_year`) REFERENCES `financial_years`(`code`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `department_budgets` ADD CONSTRAINT `department_budgets_financial_year_fkey` FOREIGN KEY (`financial_year`) REFERENCES `financial_years`(`code`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `budget_allocations` ADD CONSTRAINT `budget_allocations_financial_year_fkey` FOREIGN KEY (`financial_year`) REFERENCES `financial_years`(`code`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `budget_expenses` ADD CONSTRAINT `budget_expenses_financial_year_fkey` FOREIGN KEY (`financial_year`) REFERENCES `financial_years`(`code`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `budget_revisions` ADD CONSTRAINT `budget_revisions_financial_year_fkey` FOREIGN KEY (`financial_year`) REFERENCES `financial_years`(`code`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `budget_transfers` ADD CONSTRAINT `budget_transfers_financial_year_fkey` FOREIGN KEY (`financial_year`) REFERENCES `financial_years`(`code`) ON DELETE RESTRICT ON UPDATE RESTRICT;
