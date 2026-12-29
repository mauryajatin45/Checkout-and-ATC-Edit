-- Order cap for the test offer, and a warning when it does worse than the current one
ALTER TABLE `Experiment` ADD COLUMN `orderCap` INTEGER NULL,
    ADD COLUMN `alertPercent` INTEGER NULL,
    ADD COLUMN `alertAt` DATETIME(3) NULL,
    ADD COLUMN `alertText` TEXT NULL,
    ADD COLUMN `capReachedAt` DATETIME(3) NULL,
    ADD COLUMN `capPublishedAt` DATETIME(3) NULL;
