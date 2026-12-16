import { MOVEMENT_EFFECT, type MovementType } from "@freshflow/shared";
import { prisma } from "../db.js";

export interface ReconcileRow { productId: number; name: string; stored: { physical: number; reserved: number }; fromMovements: { physical: number; reserved: number } }

/**
 * Data-integrity safety net: replays every stock movement and compares the result with the stored balance.
 * physical = sum of signed physical effects, reserved = sum of signed reserved effects. Returns only mismatches.
 * Read-only; it never "fixes" anything (a fix is an Adjust with a reason, done by a person).
 */
export async function reconcileInventory(): Promise<{ checked: number; mismatches: ReconcileRow[] }> {
  const [products, sums] = await Promise.all([
    prisma.product.findMany({ select: { id: true, name: true, balance: { select: { physicalStock: true, reservedStock: true } } } }),
    prisma.stockMovement.groupBy({ by: ["productId", "type"], _sum: { quantity: true } }),
  ]);
  const replay = new Map<number, { physical: number; reserved: number }>();
  for (const s of sums) {
    const e = MOVEMENT_EFFECT[s.type as MovementType];
    const q = s._sum.quantity ?? 0;
    const r = replay.get(s.productId) ?? { physical: 0, reserved: 0 };
    r.physical += e.physical * q; r.reserved += e.reserved * q;
    replay.set(s.productId, r);
  }
  const mismatches: ReconcileRow[] = [];
  for (const p of products) {
    const stored = { physical: p.balance?.physicalStock ?? 0, reserved: p.balance?.reservedStock ?? 0 };
    const fromMovements = replay.get(p.id) ?? { physical: 0, reserved: 0 };
    if (stored.physical !== fromMovements.physical || stored.reserved !== fromMovements.reserved) mismatches.push({ productId: p.id, name: p.name, stored, fromMovements });
  }
  return { checked: products.length, mismatches };
}
