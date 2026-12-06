-- Granted scope list outgrew VARCHAR(191) after adding order permissions.
ALTER TABLE `Session` MODIFY `scope` TEXT NULL;
