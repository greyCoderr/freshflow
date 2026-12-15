import { randomInt } from "node:crypto";
import { MOVEMENT_EFFECT, availableStock, stockLevel, type MovementType, type RoleName, type StockAdjustInput, type StockInInput } from "@freshflow/shared";
import { Prisma } from "../generated/prisma/index.js";
import { prisma } from "../db.js";
import { HttpError } from "../lib/http.js";
import { audit } from "../lib/audit.js";
import { applyMovement, lockBalances } from "../lib/stock.js";
import { manilaYYMMDD } from "../lib/order-no.js";
import { isUniqueViolation, STOCK_TX, withTxRetry } from "../lib/tx.js";

const ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
/** Reference when staff leave it blank, e.g. SI-261215-K7Q4M (Stock In) or ADJ-261215-K7Q4M. */
export function autoReference(prefix: string, d = new Date()) {
  let code = "";
  for (let i = 0; i < 5; i++) code += ALPHABET[randomInt(ALPHABET.length)];
  return `${prefix}-${manilaYYMMDD(d)}-${code}`;
}

export interface InventoryRow {
  productId: number; name: string; category: string; unit: string; isActive: boolean;
  physical: number; reserved: number; available: number; reorderLevel: number; level: "OK" | "LOW" | "OUT"; updatedAt: string | null;
}

export async function inventoryList(): Promise<InventoryRow[]> {
  const rows = await prisma.product.findMany({ include: { balance: true }, orderBy: [{ isActive: "desc" }, { name: "asc" }] });
  return rows.map((p) => {
    const physical = p.balance?.physicalStock ?? 0, reserved = p.balance?.reservedStock ?? 0, reorderLevel = p.balance?.reorderLevel ?? 0;
    const available = availableStock(physical, reserved);
    return { productId: p.id, name: p.name, category: p.category, unit: p.unit, isActive: p.isActive, physical, reserved, available, reorderLevel,
      level: stockLevel(available, reorderLevel), updatedAt: p.balance?.updatedAt.toISOString() ?? null };
  });
}

async function inventoryRow(db: Prisma.TransactionClient | typeof prisma, productId: number): Promise<InventoryRow> {
  const p = await db.product.findUniqueOrThrow({ where: { id: productId }, include: { balance: true } });
  const physical = p.balance?.physicalStock ?? 0, reserved = p.balance?.reservedStock ?? 0, reorderLevel = p.balance?.reorderLevel ?? 0;
  const available = availableStock(physical, reserved);
  return { productId: p.id, name: p.name, category: p.category, unit: p.unit, isActive: p.isActive, physical, reserved, available, reorderLevel, level: stockLevel(available, reorderLevel), updatedAt: p.balance?.updatedAt.toISOString() ?? null };
}

export interface StockChangeResult {
  movement: { id: number; type: MovementType; quantity: number; reference: string; reason: string | null; createdAt: string };
  row: InventoryRow; replayed: boolean;
}
const keyConflict = () => new HttpError(409, "This request was already used for a different stock entry. Reload the page and try again.", "operation_key_conflict");

async function priorByKey(db: Prisma.TransactionClient | typeof prisma, key: string, productId: number, types: MovementType[]): Promise<StockChangeResult | null> {
  const m = await db.stockMovement.findUnique({ where: { operationKey: key } });
  if (!m) return null;
  if (m.productId !== productId || !types.includes(m.type)) throw keyConflict();
  return { movement: { id: m.id, type: m.type, quantity: m.quantity, reference: m.reference, reason: m.reason, createdAt: m.createdAt.toISOString() }, row: await inventoryRow(db, productId), replayed: true };
}

/**
 * Stock In and Adjust. ONE transaction: make sure a balance row exists, lock it FOR UPDATE, re-check the key and
 * the numbers on the locked row, write ONE movement (with the operationKey) and apply it, audit.
 * Adjust OUT may not take physical stock below what is reserved for customer orders.
 */
export async function changeStock(actor: { id: number; role: RoleName }, kind: "STOCK_IN" | "ADJUST", input: StockInInput | StockAdjustInput): Promise<StockChangeResult> {
  const type: MovementType = kind === "STOCK_IN" ? "STOCK_IN" : (input as StockAdjustInput).direction === "IN" ? "ADJUSTMENT_IN" : "ADJUSTMENT_OUT";
  const types: MovementType[] = kind === "STOCK_IN" ? ["STOCK_IN"] : ["ADJUSTMENT_IN", "ADJUSTMENT_OUT"];
  const early = await priorByKey(prisma, input.operationKey, input.productId, types);
  if (early) return early;
  const product = await prisma.product.findUnique({ where: { id: input.productId } });
  if (!product) throw new HttpError(404, "We could not find that product.", "not_found");
  if (kind === "STOCK_IN" && !product.isActive) {
    throw new HttpError(409, `${product.name} is no longer sold. Use Adjust if you need to correct its count.`, "product_inactive");
  }
  const reference = input.reference || autoReference(kind === "STOCK_IN" ? "SI" : "ADJ");
  // A product without a balance row gets one at zero first (no stock change), outside the stock transaction:
  // doing it inside (INSERT IGNORE) takes a shared lock that deadlocks with the FOR UPDATE below under load.
  if (!(await prisma.inventoryBalance.findUnique({ where: { productId: input.productId }, select: { productId: true } }))) {
    try { await prisma.inventoryBalance.create({ data: { productId: input.productId, physicalStock: 0, reservedStock: 0, reorderLevel: 0 } }); }
    catch (e) { if (!isUniqueViolation(e)) throw e; }
  }

  try {
    return await withTxRetry(() => prisma.$transaction(async (tx) => {
      const b = (await lockBalances(tx, [input.productId])).get(input.productId)!;
      const prior = await priorByKey(tx, input.operationKey, input.productId, types);
      if (prior) return prior;

      if (type === "ADJUSTMENT_OUT") {
        const free = b.physicalStock - b.reservedStock;
        if (input.quantity > free) {
          throw new HttpError(409,
            free <= 0
              ? `You cannot take any ${product.name} out: all ${b.physicalStock} on hand are reserved for customer orders.`
              : `You can take out at most ${free}. ${b.reservedStock} of the ${b.physicalStock} on hand are reserved for customer orders.`,
            "below_reserved", { quantity: [`At most ${Math.max(0, free)}`] }, { physical: b.physicalStock, reserved: b.reservedStock, maxOut: Math.max(0, free) });
        }
      }
      const m = await applyMovement(tx, { productId: input.productId, type, quantity: input.quantity, reference, reason: input.reason, actorId: actor.id, operationKey: input.operationKey });
      const e = MOVEMENT_EFFECT[type];
      await audit(tx, null, { actorId: actor.id, action: kind === "STOCK_IN" ? "inventory.stock_in" : "inventory.adjusted", targetType: "Product", targetId: input.productId,
        summary: `${type} ${input.quantity} (${reference}); physical ${b.physicalStock} -> ${b.physicalStock + e.physical * input.quantity}; reason: ${input.reason}` });
      return { movement: { id: m.id, type: m.type, quantity: m.quantity, reference: m.reference, reason: m.reason, createdAt: m.createdAt.toISOString() }, row: await inventoryRow(tx, input.productId), replayed: false };
    }, STOCK_TX));
  } catch (e) {
    if (!isUniqueViolation(e)) throw e;
    const prior = await priorByKey(prisma, input.operationKey, input.productId, types);
    if (prior) return prior;
    throw e;
  }
}

export async function setReorderLevel(actor: { id: number }, productId: number, reorderLevel: number): Promise<InventoryRow> {
  const p = await prisma.product.findUnique({ where: { id: productId } });
  if (!p) throw new HttpError(404, "We could not find that product.", "not_found");
  return prisma.$transaction(async (tx) => {
    // Not a stock number: the reorder level only drives the Low flag, so it is edited directly (with an audit row).
    const before = await tx.inventoryBalance.findUnique({ where: { productId } });
    await tx.inventoryBalance.upsert({ where: { productId }, update: { reorderLevel }, create: { productId, physicalStock: 0, reservedStock: 0, reorderLevel } });
    await audit(tx, null, { actorId: actor.id, action: "inventory.reorder_level", targetType: "Product", targetId: productId, summary: `reorder level ${before?.reorderLevel ?? 0} -> ${reorderLevel}` });
    return inventoryRow(tx, productId);
  });
}
