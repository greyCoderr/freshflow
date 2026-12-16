-- AlterTable
ALTER TABLE `ConcernResponse` ADD COLUMN `operationKey` VARCHAR(40) NULL;

-- CreateTable
CREATE TABLE `ConcernStatusHistory` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `concernId` INTEGER NOT NULL,
    `fromStatus` ENUM('OPEN', 'IN_REVIEW', 'RESPONDED', 'RESOLVED') NULL,
    `toStatus` ENUM('OPEN', 'IN_REVIEW', 'RESPONDED', 'RESOLVED') NOT NULL,
    `note` VARCHAR(300) NULL,
    `actorId` INTEGER NULL,
    `actorRole` VARCHAR(40) NULL,
    `operationKey` VARCHAR(40) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `ConcernStatusHistory_operationKey_key`(`operationKey`),
    INDEX `ConcernStatusHistory_concernId_createdAt_idx`(`concernId`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE UNIQUE INDEX `ConcernResponse_operationKey_key` ON `ConcernResponse`(`operationKey`);

-- CreateIndex
CREATE INDEX `ConcernResponse_concernId_createdAt_idx` ON `ConcernResponse`(`concernId`, `createdAt`);

-- CreateIndex
CREATE INDEX `FeedbackConcern_status_createdAt_idx` ON `FeedbackConcern`(`status`, `createdAt`);

-- AddForeignKey
ALTER TABLE `ConcernStatusHistory` ADD CONSTRAINT `ConcernStatusHistory_concernId_fkey` FOREIGN KEY (`concernId`) REFERENCES `FeedbackConcern`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

