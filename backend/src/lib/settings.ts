import { DEDUCT_AT_OPTIONS, type DeductAt } from "@freshflow/shared";
import type { Prisma } from "../generated/prisma/index.js";
import { prisma } from "../db.js";

type Db = Prisma.TransactionClient | typeof prisma;

/** BFDC-TBD (08 #1): pickup only until BFDC confirms delivery. Missing setting = disabled. */
export async function deliveryEnabled(db: Db = prisma): Promise<boolean> {
  const s = await db.setting.findUnique({ where: { key: "delivery_enabled" } });
  return s?.value === "true";
}

/** BFDC-TBD (08 #2): when physical stock is deducted. Missing or unknown setting = CONFIRMED. */
export async function deductAt(db: Db = prisma): Promise<DeductAt> {
  const s = await db.setting.findUnique({ where: { key: "deduct_at" } });
  return (DEDUCT_AT_OPTIONS as readonly string[]).includes(s?.value ?? "") ? (s!.value as DeductAt) : "CONFIRMED";
}

/** BFDC-TBD (08): hours a New order may wait for BFDC before it is rejected automatically. Missing or bad = 24. */
export async function newOrderExpiryHours(db: Db = prisma): Promise<number> {
  const s = await db.setting.findUnique({ where: { key: "new_order_expiry_hours" } });
  const n = Number(s?.value);
  return Number.isFinite(n) && n >= 1 && n <= 24 * 30 ? n : 24;
}
