-- AlterTable
ALTER TABLE `PostPurchaseOffer` ADD COLUMN `quantityPerKid` INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN `renewalIntervalDays` INTEGER NOT NULL DEFAULT 84,
    ADD COLUMN `renewalSwitch` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `renewalUnitPrice` VARCHAR(191) NULL,
    ADD COLUMN `renewalUnitsPerKid` INTEGER NOT NULL DEFAULT 3,
    ADD COLUMN `renewalVariantId` VARCHAR(191) NULL;

-- CreateTable
CREATE TABLE `Experiment` (
    `id` VARCHAR(191) NOT NULL,
    `shop` VARCHAR(191) NOT NULL,
    `key` VARCHAR(191) NOT NULL,
    `name` VARCHAR(191) NOT NULL,
    `type` VARCHAR(191) NOT NULL DEFAULT 'post_purchase',
    `status` VARCHAR(191) NOT NULL DEFAULT 'draft',
    `pages` TEXT NOT NULL,
    `trafficPercent` INTEGER NOT NULL DEFAULT 100,
    `notes` TEXT NULL,
    `startedAt` DATETIME(3) NULL,
    `endedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `Experiment_shop_key_key`(`shop`, `key`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `ExperimentVariant` (
    `id` VARCHAR(191) NOT NULL,
    `experimentId` VARCHAR(191) NOT NULL,
    `key` VARCHAR(191) NOT NULL,
    `name` VARCHAR(191) NOT NULL,
    `weight` INTEGER NOT NULL DEFAULT 50,
    `funnelIds` TEXT NULL,
    `position` INTEGER NOT NULL DEFAULT 0,

    INDEX `ExperimentVariant_experimentId_idx`(`experimentId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `ExperimentVisitor` (
    `id` VARCHAR(191) NOT NULL,
    `experimentId` VARCHAR(191) NOT NULL,
    `visitorId` VARCHAR(191) NOT NULL,
    `variant` VARCHAR(191) NOT NULL,
    `page` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `ExperimentVisitor_experimentId_variant_idx`(`experimentId`, `variant`),
    UNIQUE INDEX `ExperimentVisitor_experimentId_visitorId_key`(`experimentId`, `visitorId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `ExperimentCheckout` (
    `id` VARCHAR(191) NOT NULL,
    `shop` VARCHAR(191) NOT NULL,
    `token` VARCHAR(191) NOT NULL,
    `ab` VARCHAR(191) NOT NULL,
    `total` DOUBLE NULL,
    `variantIds` TEXT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `ExperimentCheckout_shop_createdAt_idx`(`shop`, `createdAt`),
    UNIQUE INDEX `ExperimentCheckout_shop_token_key`(`shop`, `token`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `ExperimentOrder` (
    `id` VARCHAR(191) NOT NULL,
    `shop` VARCHAR(191) NOT NULL,
    `orderId` VARCHAR(191) NOT NULL,
    `orderName` VARCHAR(191) NULL,
    `customerId` VARCHAR(191) NULL,
    `experimentId` VARCHAR(191) NOT NULL,
    `variant` VARCHAR(191) NOT NULL,
    `total` DOUBLE NOT NULL DEFAULT 0,
    `currency` VARCHAR(191) NULL,
    `cancelled` BOOLEAN NOT NULL DEFAULT false,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `ExperimentOrder_experimentId_variant_idx`(`experimentId`, `variant`),
    INDEX `ExperimentOrder_shop_customerId_idx`(`shop`, `customerId`),
    UNIQUE INDEX `ExperimentOrder_orderId_experimentId_key`(`orderId`, `experimentId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `SubSwitchRequest` (
    `id` VARCHAR(191) NOT NULL,
    `shop` VARCHAR(191) NOT NULL,
    `funnelId` VARCHAR(191) NOT NULL,
    `offerId` VARCHAR(191) NOT NULL,
    `referenceId` VARCHAR(191) NOT NULL,
    `customerId` VARCHAR(191) NULL,
    `orderId` VARCHAR(191) NULL,
    `experimentKey` VARCHAR(191) NULL,
    `variant` VARCHAR(191) NULL,
    `quantity` INTEGER NOT NULL DEFAULT 0,
    `kids` INTEGER NOT NULL DEFAULT 0,
    `renewalVariantId` VARCHAR(191) NOT NULL,
    `renewalUnitPrice` VARCHAR(191) NOT NULL,
    `renewalUnitsPerKid` INTEGER NOT NULL DEFAULT 3,
    `renewalIntervalDays` INTEGER NOT NULL DEFAULT 84,
    `status` VARCHAR(191) NOT NULL DEFAULT 'signed',
    `attempts` INTEGER NOT NULL DEFAULT 0,
    `nextAttemptAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `rechargeCustomerId` VARCHAR(191) NULL,
    `rechargeSubscriptionId` VARCHAR(191) NULL,
    `snapshot` TEXT NULL,
    `revertReason` VARCHAR(191) NULL,
    `detail` TEXT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `SubSwitchRequest_status_nextAttemptAt_idx`(`status`, `nextAttemptAt`),
    INDEX `SubSwitchRequest_shop_customerId_idx`(`shop`, `customerId`),
    UNIQUE INDEX `SubSwitchRequest_referenceId_offerId_key`(`referenceId`, `offerId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `Survey` (
    `id` VARCHAR(191) NOT NULL,
    `shop` VARCHAR(191) NOT NULL,
    `enabled` BOOLEAN NOT NULL DEFAULT false,
    `copy` TEXT NULL,
    `questions` TEXT NOT NULL,
    `discountEnabled` BOOLEAN NOT NULL DEFAULT true,
    `discountPercent` DOUBLE NOT NULL DEFAULT 5,
    `discountDays` INTEGER NOT NULL DEFAULT 60,
    `codePrefix` VARCHAR(191) NOT NULL DEFAULT 'THANKS',
    `sheetsWebhookUrl` TEXT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `Survey_shop_key`(`shop`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `SurveyResponse` (
    `id` VARCHAR(191) NOT NULL,
    `shop` VARCHAR(191) NOT NULL,
    `orderId` VARCHAR(191) NOT NULL,
    `orderName` VARCHAR(191) NULL,
    `customerId` VARCHAR(191) NULL,
    `email` VARCHAR(191) NULL,
    `language` VARCHAR(191) NULL,
    `answers` TEXT NOT NULL,
    `ab` VARCHAR(191) NULL,
    `discountCode` VARCHAR(191) NULL,
    `sheetsStatus` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `SurveyResponse_shop_createdAt_idx`(`shop`, `createdAt`),
    UNIQUE INDEX `SurveyResponse_shop_orderId_key`(`shop`, `orderId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `ExperimentVariant` ADD CONSTRAINT `ExperimentVariant_experimentId_fkey` FOREIGN KEY (`experimentId`) REFERENCES `Experiment`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

