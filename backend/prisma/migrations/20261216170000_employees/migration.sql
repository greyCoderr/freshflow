-- AlterTable
ALTER TABLE `Employee` ADD COLUMN `operationKey` VARCHAR(36) NULL,
    ADD COLUMN `statusReason` VARCHAR(300) NULL,
    ADD COLUMN `updatedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3);

-- AlterTable
ALTER TABLE `HrRecord` ADD COLUMN `operationKey` VARCHAR(36) NULL;

-- CreateIndex
CREATE UNIQUE INDEX `Employee_operationKey_key` ON `Employee`(`operationKey`);

-- CreateIndex
CREATE INDEX `Employee_employmentStatus_idx` ON `Employee`(`employmentStatus`);

-- CreateIndex
CREATE INDEX `Employee_fullName_idx` ON `Employee`(`fullName`);

-- CreateIndex
CREATE UNIQUE INDEX `HrRecord_operationKey_key` ON `HrRecord`(`operationKey`);

-- AddForeignKey
ALTER TABLE `HrRecord` ADD CONSTRAINT `HrRecord_createdById_fkey` FOREIGN KEY (`createdById`) REFERENCES `User`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

