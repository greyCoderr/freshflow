-- Patch 0004: cancelling (0004) and staff status changes (0005) carry an operationKey (08 D-05).
-- Each change writes exactly one OrderStatusHistory row, so the key lives there with a unique index:
-- a retry with the same key finds that row and returns the prior result instead of changing anything again.
-- Rows written before this patch (order placement) keep NULL; MySQL allows many NULLs in a unique index.
ALTER TABLE `OrderStatusHistory` ADD COLUMN `operationKey` VARCHAR(40) NULL;
CREATE UNIQUE INDEX `OrderStatusHistory_operationKey_key` ON `OrderStatusHistory`(`operationKey`);
