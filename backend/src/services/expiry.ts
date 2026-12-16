import { prisma } from "../db.js";
import { HttpError } from "../lib/http.js";
import { newOrderExpiryHours } from "../lib/settings.js";
import { moveOrder, type OrderActor } from "./orders.js";

/** The server acting on its own: no person, no permissions beyond what a reject from New needs. */
const SYSTEM: OrderActor = { id: null, role: "SYSTEM", permissions: [] };
export const EXPIRY_REASON = "No response from BFDC within the time limit";

/**
 * Stale reservations: a New order holds stock. Orders still New after `new_order_expiry_hours` (BFDC-TBD, default 24)
 * are rejected through moveOrder, the same transaction, locks, RESERVATION_RELEASED movements, customer notice and
 * audit row as a manual reject. Idempotent: the operationKey is fixed per order, so two runs (or two servers) at once
 * reject it once; an order confirmed meanwhile is left alone.
 */
export async function expireStaleOrders(now = new Date()): Promise<{ expired: number; skipped: number }> {
  const hours = await newOrderExpiryHours();
  const cutoff = new Date(now.getTime() - hours * 3_600_000);
  const stale = await prisma.order.findMany({ where: { status: "NEW", createdAt: { lt: cutoff } }, select: { id: true }, orderBy: { id: "asc" }, take: 200 });
  let expired = 0, skipped = 0;
  for (const o of stale) {
    try {
      const r = await moveOrder(SYSTEM, { kind: "staff" }, { where: { id: o.id }, to: "REJECTED", reason: EXPIRY_REASON, operationKey: `expire-order-${o.id}` });
      if (r.replayed) skipped++; else expired++;
    } catch (e) {
      // Staff moved it on between the list and the lock: nothing to do.
      if (e instanceof HttpError && e.code === "invalid_transition") { skipped++; continue; }
      throw e;
    }
  }
  return { expired, skipped };
}

/** Runs the expiry every 10 minutes inside the server process. Errors are logged, never crash the server. */
export function startOrderExpiryJob(log: (msg: string) => void = console.log) {
  const run = () => expireStaleOrders().then((r) => { if (r.expired) log(`Order expiry: ${r.expired} New order(s) rejected after the time limit.`); })
    .catch((e: unknown) => log(`Order expiry failed: ${e instanceof Error ? e.name : "error"}`));
  void run();
  return setInterval(run, 10 * 60_000).unref();
}
