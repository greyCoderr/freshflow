-- AlterTable
ALTER TABLE `Member` ADD COLUMN `operationKey` VARCHAR(40) NULL,
    ADD COLUMN `statusReason` VARCHAR(300) NULL;

-- CreateTable
CREATE TABLE `NumberSequence` (
    `key` VARCHAR(40) NOT NULL,
    `value` INTEGER NOT NULL DEFAULT 0,

    PRIMARY KEY (`key`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE UNIQUE INDEX `Member_operationKey_key` ON `Member`(`operationKey`);

-- CreateIndex
CREATE INDEX `Member_status_idx` ON `Member`(`status`);

-- CreateIndex
CREATE INDEX `Member_fullName_idx` ON `Member`(`fullName`);

