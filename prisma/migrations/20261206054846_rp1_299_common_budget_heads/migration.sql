-- RP1-299 Budget Heads become one common list (no estate, no financial year). Keep one row per code: a live one,
-- of the first estate, of its latest year (its sub heads stay); the copies and their sub heads go. Budget records
-- keep their head codes, so nothing is relinked.
DELETE h FROM `budget_heads` h
JOIN (
    SELECT b.`id`,
        ROW_NUMBER() OVER (
            PARTITION BY b.`code`
            ORDER BY (b.`deleted_at` IS NOT NULL), e.`created_at`, e.`id`, b.`financial_year` DESC, b.`id`
        ) AS `n`
    FROM `budget_heads` b
    JOIN `estates` e ON e.`id` = b.`estate_id`
) r ON r.`id` = h.`id`
WHERE r.`n` > 1;

-- DropForeignKey
ALTER TABLE `budget_heads` DROP FOREIGN KEY `budget_heads_estate_id_financial_year_fkey`;
ALTER TABLE `budget_heads` DROP FOREIGN KEY `budget_heads_estate_id_fkey`;

-- DropIndex
DROP INDEX `budget_heads_deleted_at_estate_id_financial_year_sort_order_idx` ON `budget_heads`;
DROP INDEX `budget_heads_estate_id_financial_year_code_key` ON `budget_heads`;

-- AlterTable
ALTER TABLE `budget_heads` DROP COLUMN `estate_id`,
    DROP COLUMN `financial_year`;

-- CreateIndex
CREATE UNIQUE INDEX `budget_heads_code_key` ON `budget_heads`(`code`);
CREATE INDEX `budget_heads_deleted_at_sort_order_idx` ON `budget_heads`(`deleted_at`, `sort_order`);
