-- AlterTable
ALTER TABLE `ExperimentCosts` ADD COLUMN `autoCancelEmails` TEXT NULL,
    ADD COLUMN `autoCancelDelayMin` INTEGER NOT NULL DEFAULT 30;

-- CreateTable
CREATE TABLE `TestOrderCleanup` (
    `id` VARCHAR(191) NOT NULL,
    `shop` VARCHAR(191) NOT NULL,
    `orderId` VARCHAR(191) NOT NULL,
    `orderName` VARCHAR(191) NULL,
    `email` VARCHAR(191) NULL,
    `customerId` VARCHAR(191) NULL,
    `orderCreatedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `cancelAfter` DATETIME(3) NOT NULL,
    `status` VARCHAR(191) NOT NULL DEFAULT 'pending',
    `orderCancelled` BOOLEAN NOT NULL DEFAULT false,
    `subsCancelled` TEXT NULL,
    `attempts` INTEGER NOT NULL DEFAULT 0,
    `detail` TEXT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `TestOrderCleanup_shop_orderId_key`(`shop`, `orderId`),
    INDEX `TestOrderCleanup_status_cancelAfter_idx`(`status`, `cancelAfter`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
