-- CreateTable
CREATE TABLE `budget_heads` (
    `id` CHAR(26) NOT NULL,
    `estate_id` CHAR(26) NOT NULL,
    `financial_year` VARCHAR(9) NOT NULL,
    `code` VARCHAR(40) NOT NULL,
    `name` VARCHAR(120) NOT NULL,
    `category` VARCHAR(10) NOT NULL,
    `departments` JSON NOT NULL,
    `unit` VARCHAR(20) NULL,
    `sort_order` INTEGER NOT NULL DEFAULT 0,
    `status` VARCHAR(10) NOT NULL DEFAULT 'ACTIVE',
    `description` TEXT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `created_by` CHAR(26) NOT NULL,
    `updated_at` DATETIME(3) NOT NULL,
    `updated_by` CHAR(26) NOT NULL,
    `deleted_at` DATETIME(3) NULL,
    `deleted_by` CHAR(26) NULL,

    INDEX `budget_heads_deleted_at_estate_id_financial_year_sort_order_idx`(`deleted_at`, `estate_id`, `financial_year`, `sort_order`),
    UNIQUE INDEX `budget_heads_estate_id_financial_year_code_key`(`estate_id`, `financial_year`, `code`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `budget_sub_heads` (
    `id` CHAR(26) NOT NULL,
    `budget_head_id` CHAR(26) NOT NULL,
    `position` INTEGER NOT NULL,
    `code` VARCHAR(60) NOT NULL,
    `name` VARCHAR(120) NOT NULL,
    `unit` VARCHAR(20) NULL,
    `status` VARCHAR(10) NOT NULL DEFAULT 'ACTIVE',

    INDEX `budget_sub_heads_budget_head_id_idx`(`budget_head_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `budget_heads` ADD CONSTRAINT `budget_heads_estate_id_fkey` FOREIGN KEY (`estate_id`) REFERENCES `estates`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `budget_heads` ADD CONSTRAINT `budget_heads_estate_id_financial_year_fkey` FOREIGN KEY (`estate_id`, `financial_year`) REFERENCES `financial_years`(`estate_id`, `code`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `budget_sub_heads` ADD CONSTRAINT `budget_sub_heads_budget_head_id_fkey` FOREIGN KEY (`budget_head_id`) REFERENCES `budget_heads`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;


-- Seed: the 13 heads and sub heads of RP1-242 for every estate and each of its financial years (deleted years left
-- out), all budget departments allowed, Active. Ids are fixed from estate + year + code.
INSERT INTO `budget_heads` (`id`, `estate_id`, `financial_year`, `code`, `name`, `category`, `departments`, `unit`, `sort_order`, `status`, `created_at`, `created_by`, `updated_at`, `updated_by`)
SELECT
    CONCAT('01BH', UPPER(LEFT(MD5(CONCAT(y.`estate_id`, '|', y.`code`, '|', h.`code`)), 22))),
    y.`estate_id`, y.`code`, h.`code`, h.`name`, h.`category`, CAST('["AGRICULTURE","FACTORY","HR_LABOUR","ENGINEERING","ADMINISTRATION","ESTATE_OPERATIONS"]' AS JSON), h.`unit`, h.`sort_order`, 'ACTIVE',
    NOW(3), u.`id`, NOW(3), u.`id`
FROM `financial_years` y
CROSS JOIN (
    SELECT 'LABOUR_WAGES' AS code, 'Labour & Wages' AS name, 'OPEX' AS category, 'MAN_DAY' AS unit, 1 AS sort_order
    UNION ALL SELECT 'FERTILIZER' AS code, 'Fertilizer' AS name, 'OPEX' AS category, 'KG' AS unit, 2 AS sort_order
    UNION ALL SELECT 'PESTICIDE' AS code, 'Pesticide' AS name, 'OPEX' AS category, 'LTR' AS unit, 3 AS sort_order
    UNION ALL SELECT 'WEEDING_FIELD' AS code, 'Weeding & Field Maintenance' AS name, 'OPEX' AS category, NULL AS unit, 4 AS sort_order
    UNION ALL SELECT 'FUEL_TRANSPORT' AS code, 'Fuel & Transport' AS name, 'OPEX' AS category, 'LTR' AS unit, 5 AS sort_order
    UNION ALL SELECT 'FACTORY_OPERATING' AS code, 'Factory Operating' AS name, 'OPEX' AS category, NULL AS unit, 6 AS sort_order
    UNION ALL SELECT 'REPAIR_MAINTENANCE' AS code, 'Repair & Maintenance' AS name, 'OPEX' AS category, NULL AS unit, 7 AS sort_order
    UNION ALL SELECT 'ADMINISTRATION' AS code, 'Administration' AS name, 'OPEX' AS category, NULL AS unit, 8 AS sort_order
    UNION ALL SELECT 'OTHERS' AS code, 'Others' AS name, 'OPEX' AS category, NULL AS unit, 9 AS sort_order
    UNION ALL SELECT 'PLANTATION_DEVELOPMENT' AS code, 'Plantation Development' AS name, 'CAPEX' AS category, NULL AS unit, 10 AS sort_order
    UNION ALL SELECT 'MACHINERY_EQUIPMENT' AS code, 'Machinery & Equipment' AS name, 'CAPEX' AS category, 'NOS' AS unit, 11 AS sort_order
    UNION ALL SELECT 'BUILDING_INFRASTRUCTURE' AS code, 'Building & Infrastructure' AS name, 'CAPEX' AS category, NULL AS unit, 12 AS sort_order
    UNION ALL SELECT 'IT_EQUIPMENT' AS code, 'IT Equipment' AS name, 'CAPEX' AS category, 'NOS' AS unit, 13 AS sort_order
) h
CROSS JOIN (SELECT `id` FROM `users` ORDER BY `created_at`, `id` LIMIT 1) u
WHERE y.`deleted_at` IS NULL;

INSERT INTO `budget_sub_heads` (`id`, `budget_head_id`, `position`, `code`, `name`, `unit`, `status`)
SELECT
    CONCAT('01BS', UPPER(LEFT(MD5(CONCAT(b.`id`, '|', s.`code`)), 22))),
    b.`id`, s.`position`, s.`code`, s.`name`, NULL, 'ACTIVE'
FROM `budget_heads` b
JOIN (
    SELECT 'LABOUR_WAGES' AS head, 1 AS position, 'LABOUR_PERMANENT_LABOUR' AS code, 'Permanent Labour' AS name
    UNION ALL SELECT 'LABOUR_WAGES' AS head, 2 AS position, 'LABOUR_CASUAL_LABOUR' AS code, 'Casual Labour' AS name
    UNION ALL SELECT 'LABOUR_WAGES' AS head, 3 AS position, 'LABOUR_OVERTIME' AS code, 'Overtime' AS name
    UNION ALL SELECT 'LABOUR_WAGES' AS head, 4 AS position, 'LABOUR_RATION_BENEFITS' AS code, 'Ration & Benefits' AS name
    UNION ALL SELECT 'FERTILIZER' AS head, 1 AS position, 'FERTILIZER_UREA' AS code, 'Urea' AS name
    UNION ALL SELECT 'FERTILIZER' AS head, 2 AS position, 'FERTILIZER_TSP' AS code, 'TSP' AS name
    UNION ALL SELECT 'FERTILIZER' AS head, 3 AS position, 'FERTILIZER_MOP' AS code, 'MOP' AS name
    UNION ALL SELECT 'FERTILIZER' AS head, 4 AS position, 'FERTILIZER_ZINC_SULPHATE' AS code, 'Zinc Sulphate' AS name
    UNION ALL SELECT 'FERTILIZER' AS head, 5 AS position, 'FERTILIZER_DOLOMITE' AS code, 'Dolomite' AS name
    UNION ALL SELECT 'PESTICIDE' AS head, 1 AS position, 'PESTICIDE_INSECTICIDE' AS code, 'Insecticide' AS name
    UNION ALL SELECT 'PESTICIDE' AS head, 2 AS position, 'PESTICIDE_FUNGICIDE' AS code, 'Fungicide' AS name
    UNION ALL SELECT 'PESTICIDE' AS head, 3 AS position, 'PESTICIDE_HERBICIDE' AS code, 'Herbicide' AS name
    UNION ALL SELECT 'WEEDING_FIELD' AS head, 1 AS position, 'WEEDING_MANUAL_WEEDING' AS code, 'Manual Weeding' AS name
    UNION ALL SELECT 'WEEDING_FIELD' AS head, 2 AS position, 'WEEDING_CHEMICAL_WEEDING' AS code, 'Chemical Weeding' AS name
    UNION ALL SELECT 'WEEDING_FIELD' AS head, 3 AS position, 'WEEDING_DRAIN_CLEANING' AS code, 'Drain Cleaning' AS name
    UNION ALL SELECT 'FUEL_TRANSPORT' AS head, 1 AS position, 'FUEL_DIESEL' AS code, 'Diesel' AS name
    UNION ALL SELECT 'FUEL_TRANSPORT' AS head, 2 AS position, 'FUEL_PETROL' AS code, 'Petrol' AS name
    UNION ALL SELECT 'FUEL_TRANSPORT' AS head, 3 AS position, 'FUEL_LUBRICANTS' AS code, 'Lubricants' AS name
    UNION ALL SELECT 'FUEL_TRANSPORT' AS head, 4 AS position, 'FUEL_VEHICLE_HIRE' AS code, 'Vehicle Hire' AS name
    UNION ALL SELECT 'FACTORY_OPERATING' AS head, 1 AS position, 'FACTORY_GAS' AS code, 'Gas' AS name
    UNION ALL SELECT 'FACTORY_OPERATING' AS head, 2 AS position, 'FACTORY_ELECTRICITY' AS code, 'Electricity' AS name
    UNION ALL SELECT 'FACTORY_OPERATING' AS head, 3 AS position, 'FACTORY_PACKING_MATERIALS' AS code, 'Packing Materials' AS name
    UNION ALL SELECT 'FACTORY_OPERATING' AS head, 4 AS position, 'FACTORY_FACTORY_CONSUMABLES' AS code, 'Factory Consumables' AS name
    UNION ALL SELECT 'REPAIR_MAINTENANCE' AS head, 1 AS position, 'MAINT_MACHINE_MAINTENANCE' AS code, 'Machine Maintenance' AS name
    UNION ALL SELECT 'REPAIR_MAINTENANCE' AS head, 2 AS position, 'MAINT_FIELD_MAINTENANCE' AS code, 'Field Maintenance' AS name
    UNION ALL SELECT 'REPAIR_MAINTENANCE' AS head, 3 AS position, 'MAINT_ROAD_DRAIN_REPAIR' AS code, 'Road & Drain Repair' AS name
    UNION ALL SELECT 'REPAIR_MAINTENANCE' AS head, 4 AS position, 'MAINT_BUILDING_REPAIR' AS code, 'Building Repair' AS name
    UNION ALL SELECT 'ADMINISTRATION' AS head, 1 AS position, 'ADMIN_OFFICE_EXPENSES' AS code, 'Office Expenses' AS name
    UNION ALL SELECT 'ADMINISTRATION' AS head, 2 AS position, 'ADMIN_COMMUNICATION' AS code, 'Communication' AS name
    UNION ALL SELECT 'ADMINISTRATION' AS head, 3 AS position, 'ADMIN_TRAVEL' AS code, 'Travel' AS name
    UNION ALL SELECT 'ADMINISTRATION' AS head, 4 AS position, 'ADMIN_PROFESSIONAL_FEES' AS code, 'Professional Fees' AS name
    UNION ALL SELECT 'OTHERS' AS head, 1 AS position, 'OTHERS_MISCELLANEOUS' AS code, 'Miscellaneous' AS name
    UNION ALL SELECT 'PLANTATION_DEVELOPMENT' AS head, 1 AS position, 'PLANTATION_NEW_PLANTING' AS code, 'New Planting' AS name
    UNION ALL SELECT 'PLANTATION_DEVELOPMENT' AS head, 2 AS position, 'PLANTATION_INFILLING' AS code, 'Infilling' AS name
    UNION ALL SELECT 'PLANTATION_DEVELOPMENT' AS head, 3 AS position, 'PLANTATION_SHADE_TREES' AS code, 'Shade Trees' AS name
    UNION ALL SELECT 'PLANTATION_DEVELOPMENT' AS head, 4 AS position, 'PLANTATION_NURSERY' AS code, 'Nursery' AS name
    UNION ALL SELECT 'MACHINERY_EQUIPMENT' AS head, 1 AS position, 'MACHINERY_FACTORY_MACHINERY' AS code, 'Factory Machinery' AS name
    UNION ALL SELECT 'MACHINERY_EQUIPMENT' AS head, 2 AS position, 'MACHINERY_TRACTOR_VEHICLES' AS code, 'Tractor & Vehicles' AS name
    UNION ALL SELECT 'MACHINERY_EQUIPMENT' AS head, 3 AS position, 'MACHINERY_IRRIGATION_EQUIPMENT' AS code, 'Irrigation Equipment' AS name
    UNION ALL SELECT 'BUILDING_INFRASTRUCTURE' AS head, 1 AS position, 'BUILDING_BUILDINGS' AS code, 'Buildings' AS name
    UNION ALL SELECT 'BUILDING_INFRASTRUCTURE' AS head, 2 AS position, 'BUILDING_ROADS_BRIDGES' AS code, 'Roads & Bridges' AS name
    UNION ALL SELECT 'BUILDING_INFRASTRUCTURE' AS head, 3 AS position, 'BUILDING_LABOUR_HOUSING' AS code, 'Labour Housing' AS name
    UNION ALL SELECT 'IT_EQUIPMENT' AS head, 1 AS position, 'IT_COMPUTERS' AS code, 'Computers' AS name
    UNION ALL SELECT 'IT_EQUIPMENT' AS head, 2 AS position, 'IT_SOFTWARE' AS code, 'Software' AS name
    UNION ALL SELECT 'IT_EQUIPMENT' AS head, 3 AS position, 'IT_NETWORK' AS code, 'Network' AS name
) s ON s.`head` = b.`code`;
