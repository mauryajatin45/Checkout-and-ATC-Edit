-- Private results link + the ad campaign of the visit that entered the test
ALTER TABLE `Experiment` ADD COLUMN `shareToken` VARCHAR(191) NULL;
ALTER TABLE `ExperimentVisitor` ADD COLUMN `entryCampaign` VARCHAR(191) NULL;

-- Meta ad accounts whose spend is matched to test visitors
ALTER TABLE `ExperimentCosts` ADD COLUMN `metaAccountIds` TEXT NULL,
    ADD COLUMN `metaSyncError` TEXT NULL,
    ADD COLUMN `metaSyncedAt` DATETIME(3) NULL,
    ADD COLUMN `metaTimezone` VARCHAR(191) NULL;

CREATE TABLE `AdSpendDay` (
    `id` VARCHAR(191) NOT NULL,
    `shop` VARCHAR(191) NOT NULL,
    `date` VARCHAR(191) NOT NULL,
    `accountId` VARCHAR(191) NOT NULL,
    `campaignId` VARCHAR(191) NOT NULL,
    `campaignName` VARCHAR(191) NOT NULL,
    `spend` DOUBLE NOT NULL DEFAULT 0,
    `clicks` INTEGER NOT NULL DEFAULT 0,
    `landingViews` INTEGER NOT NULL DEFAULT 0,
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `AdSpendDay_shop_date_idx`(`shop`, `date`),
    UNIQUE INDEX `AdSpendDay_shop_date_campaignId_key`(`shop`, `date`, `campaignId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE UNIQUE INDEX `Experiment_shareToken_key` ON `Experiment`(`shareToken`);
