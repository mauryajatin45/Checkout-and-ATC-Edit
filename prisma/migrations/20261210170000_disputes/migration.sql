ALTER TABLE `ExperimentOrder` ADD COLUMN `disputes` TEXT NULL, ADD COLUMN `chargebackCount` INTEGER NOT NULL DEFAULT 0;
UPDATE `ExperimentOrder` SET `chargebackCount` = 1 WHERE `chargeback` > 0;
