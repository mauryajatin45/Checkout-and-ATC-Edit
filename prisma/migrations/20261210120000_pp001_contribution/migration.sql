ALTER TABLE `Experiment` ADD COLUMN `code` VARCHAR(191) NULL, ADD COLUMN `sampleSizePerArm` INTEGER NULL, ADD COLUMN `minDays` INTEGER NOT NULL DEFAULT 14;

ALTER TABLE `ExperimentVisitor` ADD COLUMN `device` VARCHAR(191) NULL, ADD COLUMN `returning` BOOLEAN NULL, ADD COLUMN `campaign` VARCHAR(191) NULL, ADD COLUMN `atcAt` DATETIME(3) NULL;

ALTER TABLE `ExperimentOrder`
  ADD COLUMN `kind` VARCHAR(191) NOT NULL DEFAULT 'first',
  ADD COLUMN `parentOrderId` VARCHAR(191) NULL,
  ADD COLUMN `visitorId` VARCHAR(191) NULL,
  ADD COLUMN `checkoutToken` VARCHAR(191) NULL,
  ADD COLUMN `netRevenue` DOUBLE NOT NULL DEFAULT 0,
  ADD COLUMN `refunded` DOUBLE NOT NULL DEFAULT 0,
  ADD COLUMN `chargeback` DOUBLE NOT NULL DEFAULT 0,
  ADD COLUMN `kidsBags` INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN `adultBags` INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN `kids` INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN `hasAdults` BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN `lang` VARCHAR(191) NULL,
  ADD COLUMN `charges` INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN `upsellDeclines` INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN `excluded` BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN `updatedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3);

CREATE TABLE `ExperimentSub` (
  `id` VARCHAR(191) NOT NULL,
  `shop` VARCHAR(191) NOT NULL,
  `experimentId` VARCHAR(191) NOT NULL,
  `variant` VARCHAR(191) NOT NULL,
  `orderId` VARCHAR(191) NOT NULL,
  `customerId` VARCHAR(191) NULL,
  `subscriptionId` VARCHAR(191) NULL,
  `tagStatus` VARCHAR(191) NOT NULL DEFAULT 'pending',
  `status` VARCHAR(191) NULL,
  `cancelledAt` DATETIME(3) NULL,
  `attempts` INTEGER NOT NULL DEFAULT 0,
  `nextAttemptAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `checkedAt` DATETIME(3) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE INDEX `ExperimentSub_orderId_experimentId_subscriptionId_key`(`orderId`, `experimentId`, `subscriptionId`),
  INDEX `ExperimentSub_shop_tagStatus_nextAttemptAt_idx`(`shop`, `tagStatus`, `nextAttemptAt`),
  INDEX `ExperimentSub_experimentId_variant_idx`(`experimentId`, `variant`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `ExperimentCosts` (
  `id` VARCHAR(191) NOT NULL,
  `shop` VARCHAR(191) NOT NULL,
  `kidsBagCogs` DOUBLE NOT NULL DEFAULT 0,
  `adultBagCogs` DOUBLE NOT NULL DEFAULT 0,
  `shipPerOrder` DOUBLE NOT NULL DEFAULT 0,
  `shipPerExtraBag` DOUBLE NOT NULL DEFAULT 0,
  `feePercent` DOUBLE NOT NULL DEFAULT 0,
  `feeFixed` DOUBLE NOT NULL DEFAULT 0,
  `chargebackFee` DOUBLE NOT NULL DEFAULT 0,
  `internalEmails` TEXT NULL,
  `internalTags` TEXT NULL,
  `updatedAt` DATETIME(3) NOT NULL,
  UNIQUE INDEX `ExperimentCosts_shop_key`(`shop`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
