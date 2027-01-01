-- The split check starts again when a running test's traffic shares change
ALTER TABLE `Experiment` ADD COLUMN `splitChangedAt` DATETIME(3) NULL;
-- The $15 kids test went from 70/30 to 50/50 before this column existed
UPDATE `Experiment` SET `splitChangedAt` = '2027-01-01 01:43:24.000' WHERE `key` = 'pdp-kids-15-v2';
