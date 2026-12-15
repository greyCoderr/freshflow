-- Patch 0006: Stock In, Adjust and raw-material movements carry an operationKey (08 D-05).
-- Each of those requests writes exactly one movement row, so the key lives on that row with a unique index:
-- a retry with the same key finds the row and returns the prior result instead of moving stock twice.
-- Movements written by orders and POS keep NULL (their idempotency lives on Order / Sale / OrderStatusHistory).
ALTER TABLE `StockMovement` ADD COLUMN `operationKey` VARCHAR(40) NULL;
CREATE UNIQUE INDEX `StockMovement_operationKey_key` ON `StockMovement`(`operationKey`);
ALTER TABLE `MaterialMovement` ADD COLUMN `operationKey` VARCHAR(40) NULL;
CREATE UNIQUE INDEX `MaterialMovement_operationKey_key` ON `MaterialMovement`(`operationKey`);
-- Reference for raw-material receipts (delivery receipt no. etc.), like StockMovement.reference.
ALTER TABLE `MaterialMovement` ADD COLUMN `reference` VARCHAR(40) NULL;
CREATE INDEX `MaterialMovement_materialId_createdAt_idx` ON `MaterialMovement`(`materialId`, `createdAt`);
