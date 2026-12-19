-- Survey: keep what each question asked, so reworded questions never relabel earlier answers.
ALTER TABLE `Survey` ADD COLUMN `archive` TEXT NULL;
ALTER TABLE `SurveyResponse` ADD COLUMN `questions` TEXT NULL;
