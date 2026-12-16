import {
  canMoveOrder, ORDER_STATUS_LABELS, REASON_REQUIRED, reachesDeduction,
  type OrderStatus, type Permission, type RoleName,
} from "@freshflow/shared";
import type { Prisma } from "../generated/prisma/index.js";
import { prisma } from "../db.js";
import { HttpError } from "../lib/http.js";
import { audit } from "../lib/audit.js";
import { deductAt, deliveryEnabled } from "../lib/settings.js";
import { applyMovement, lockBalances } from "../lib/stock.js";
import { isUniqueViolation, STOCK_TX, withTxRetry } from "../lib/tx.js";

type Tx = Prisma.TransactionClient;

/** id null + role SYSTEM = the server itself (the stale-order expiry job), never a signed-in person. */
export interface OrderActor { id: number | null; role: RoleName | "SYSTEM"; permissions: readonly Permission[] }

/** Who is asking decides which order a number or id may reach (object-level authorization). */
export type OrderScope = { kind: "customer"; userId: number } | { kind: "staff" };

export interface MoveOrderInput {
  /** Customer routes find the order by number inside their own account; staff routes by id. */
  where: { orderNo: string } | { id: number };
  to: OrderStatus;
  reason?: string | null;
  operationKey: string;
}
export interface MoveResult { orderId: number; replayed: boolean }

const notFound = (scope: OrderScope) =>
  new HttpError(404, scope.kind === "customer" ? "We could not find that order in your account." : "We could not find that order.", "not_found");
const keyConflict = () => new HttpError(409, "This request was already used for another order. Reload the page and try again.", "operation_key_conflict");

/**
 * Same operationKey seen before: return the earlier result, change nothing.
 * The key must belong to the same order (and, for customers, to their own order), or it is refused without
 * saying anything about the other order.
 */
async function priorByKey(db: Tx | typeof prisma, operationKey: string, orderId: number | null): Promise<MoveResult | null> {
  const h = await db.orderStatusHistory.findUnique({ where: { operationKey }, select: { orderId: true } });
  if (!h) return null;
  if (orderId != null && h.orderId !== orderId) throw keyConflict();
  return { orderId: h.orderId, replayed: true };
}

/** Finds the order the caller may touch. Customers: own orders only, same 404 as a missing order. */
async function findOrderId(db: Tx | typeof prisma, scope: OrderScope, where: MoveOrderInput["where"]): Promise<number | null> {
  const o = await db.order.findFirst({
    where: { ...("id" in where ? { id: where.id } : { orderNo: where.orderNo }), ...(scope.kind === "customer" ? { customer: { userId: scope.userId } } : {}) },
    select: { id: true },
  });
  return o?.id ?? null;
}

/**
 * The one place an order changes status. ONE transaction:
 *   1. find the order inside the caller's scope (customer: own orders only)
 *   2. lock the Order row FOR UPDATE (two staff pressing Confirm at once, or staff confirming while the customer
 *      cancels, run one after the other), then check the operationKey again on the locked state
 *   3. check the move against the shared state machine, the caller's rights and the reason rule
 *   4. lock the InventoryBalance rows (ascending product id) and write the stock consequence as movements:
 *        - reaching the deduction status (Setting deduct_at): ORDER_OUT per line (physical -q, reserved -q), deducted = true
 *        - rejected/cancelled before deduction: RESERVATION_RELEASED per line (reserved -q)
 *        - cancelled after deduction: ADJUSTMENT_IN per line, stock returned (BFDC-TBD 08 #6)
 *   5. update the order, write the history row (actor, role, reason, operationKey), notify the customer when staff
 *      moved the order, audit staff changes
 */
export async function moveOrder(actor: OrderActor, scope: OrderScope, input: MoveOrderInput): Promise<MoveResult> {
  const reason = input.reason?.trim() || null;
  for (let attempt = 1; ; attempt++) {
    try {
      return await withTxRetry(() => prisma.$transaction(async (tx) => {
        const id = await findOrderId(tx, scope, input.where);
        if (id == null) {
          // A key that was used on an order this caller cannot see must not reveal anything either.
          if (await tx.orderStatusHistory.findUnique({ where: { operationKey: input.operationKey }, select: { id: true } })) throw keyConflict();
          throw notFound(scope);
        }
        const locked = await tx.$queryRaw<{ status: OrderStatus; deducted: number | boolean }[]>`
          SELECT \`status\`, \`deducted\` FROM \`Order\` WHERE \`id\` = ${id} FOR UPDATE`;
        const from = locked[0]!.status;
        const deducted = Boolean(Number(locked[0]!.deducted));

        const prior = await priorByKey(tx, input.operationKey, id);
        if (prior) return prior;

        // Customer cancel pressed twice with two different keys (two tabs): the order is already cancelled,
        // so answer with it instead of an error. Nothing is written the second time.
        if (scope.kind === "customer" && from === "CANCELLED" && input.to === "CANCELLED") return { orderId: id, replayed: true };

        checkMove(actor, scope, from, input.to, reason, await deliveryEnabled(tx));

        const order = await tx.order.findUniqueOrThrow({ where: { id }, include: { items: { orderBy: { productId: "asc" } }, customer: { select: { userId: true } } } });
        const stockReason = await applyStockConsequence(tx, actor, order, from, input.to, deducted, reason);

        await tx.order.update({ where: { id }, data: { status: input.to, ...(stockReason.deducted !== deducted ? { deducted: stockReason.deducted } : {}) } });
        await tx.orderStatusHistory.create({
          data: { orderId: id, fromStatus: from, toStatus: input.to, reason, actorId: actor.id, actorRole: actor.role, operationKey: input.operationKey },
        });
        if (scope.kind === "staff") {
          // The customer hears about every step staff take, since each one changes what happens next for them.
          await tx.notification.create({ data: customerNotice(order.customer.userId, order.orderNo, input.to, reason) });
          await audit(tx, null, {
            actorId: actor.id, action: "order.status_changed", targetType: "Order", targetId: id,
            summary: `${order.orderNo}: ${from} -> ${input.to}${stockReason.effect ? ` (${stockReason.effect})` : ""}${reason ? `; reason: ${reason}` : ""}`,
          });
        }
        return { orderId: id, replayed: false };
      }, STOCK_TX));
    } catch (e) {
      if (!isUniqueViolation(e)) throw e;
      // Another request with the same key committed first: return its result.
      const prior = await priorByKey(prisma, input.operationKey, null);
      if (prior) {
        const mine = await findOrderId(prisma, scope, input.where);
        if (mine !== prior.orderId) throw keyConflict();
        return prior;
      }
      if (attempt >= 3) throw e;
    }
  }
}

function checkMove(actor: OrderActor, scope: OrderScope, from: OrderStatus, to: OrderStatus, reason: string | null, delivery: boolean) {
  if (scope.kind === "customer") {
    if (to !== "CANCELLED") throw new HttpError(403, "You do not have access to this.", "forbidden");
    // BFDC-TBD (08 #3): customers may cancel only while the order is New.
    if (from !== "NEW") {
      throw new HttpError(409, `This order is ${ORDER_STATUS_LABELS[from]} and can no longer be cancelled here. Please contact the BFDC office.`, "not_cancellable", undefined, { status: from });
    }
  } else {
    if (!canMoveOrder(from, to, delivery)) {
      throw new HttpError(409, `An order that is ${ORDER_STATUS_LABELS[from]} cannot be moved to ${ORDER_STATUS_LABELS[to]}. Reload to see its current status.`, "invalid_transition", undefined, { status: from });
    }
    // BFDC-TBD (08 #6): cancelling after New ("late cancel") needs its own permission (ADMIN by default).
    if (to === "CANCELLED" && from !== "NEW" && !actor.permissions.includes("order.cancel_late")) {
      throw new HttpError(403, "Only an administrator can cancel an order after it is confirmed.", "forbidden");
    }
  }
  if (REASON_REQUIRED.includes(to) && !reason) {
    throw new HttpError(400, "Please check the highlighted fields.", "validation", { reason: ["Give a reason. The customer will see it."] });
  }
}

type OrderWithItems = Prisma.OrderGetPayload<{ include: { items: true; customer: { select: { userId: true } } } }>;

async function applyStockConsequence(tx: Tx, actor: OrderActor, order: OrderWithItems, from: OrderStatus, to: OrderStatus, deducted: boolean, reason: string | null) {
  const ended = to === "REJECTED" || to === "CANCELLED";
  const deductNow = !ended && !deducted && reachesDeduction(to, await deductAt(tx));
  if (!ended && !deductNow) return { deducted, effect: null as string | null };

  // Sum per product (an order has one line per product, but do not rely on it).
  const qty = new Map<number, number>();
  for (const i of order.items) qty.set(i.productId, (qty.get(i.productId) ?? 0) + i.quantity);
  const balances = await lockBalances(tx, [...qty.keys()]);

  for (const [productId, q] of [...qty].sort((a, b) => a[0] - b[0])) {
    const b = balances.get(productId);
    if (!b) throw new Error(`no balance row for product ${productId}`); // every order line was reserved against one
    const base = { productId, quantity: q, reference: order.orderNo, actorId: actor.id };
    if (deductNow) {
      // Re-check on the locked numbers. The reservation guarantees this; failing here means the data is inconsistent.
      if (b.reservedStock < q || b.physicalStock < q) {
        throw new HttpError(409, "Stock records for this order do not match. Check Inventory before confirming.", "stock_mismatch", undefined, { productId });
      }
      await applyMovement(tx, { ...base, type: "ORDER_OUT", reason: `Order ${ORDER_STATUS_LABELS[to].toLowerCase()}: stock deducted` });
    } else if (!deducted) {
      if (b.reservedStock < q) throw new HttpError(409, "Stock records for this order do not match. Check Inventory.", "stock_mismatch", undefined, { productId });
      await applyMovement(tx, { ...base, type: "RESERVATION_RELEASED", reason: `Order ${to === "REJECTED" ? "rejected" : "cancelled"} from ${ORDER_STATUS_LABELS[from]}: ${reason ?? ""}`.slice(0, 300) });
    } else {
      // BFDC-TBD (08 #6): goods already counted out go back on the shelf. BFDC may prefer a write-off instead.
      await applyMovement(tx, { ...base, type: "ADJUSTMENT_IN", reason: `Returned to stock: order cancelled after deduction (${ORDER_STATUS_LABELS[from]}): ${reason ?? ""}`.slice(0, 300) });
    }
  }
  if (deductNow) return { deducted: true, effect: "stock deducted" };
  return { deducted, effect: deducted ? "stock returned" : "reservation released" };
}

function customerNotice(userId: number, orderNo: string, to: OrderStatus, reason: string | null) {
  const text: Partial<Record<OrderStatus, string>> = {
    CONFIRMED: "BFDC confirmed your order. We will tell you when it is ready.",
    PREPARING: "Your order is being prepared.",
    READY_FOR_PICKUP: "Your order is ready for pickup. Bring your order number.",
    OUT_FOR_DELIVERY: "Your order is on its way.",
    COMPLETED: "Your order is complete. Thank you.",
    REJECTED: `BFDC could not accept your order. Reason: ${reason ?? ""}`,
    CANCELLED: `Your order was cancelled by BFDC. Reason: ${reason ?? ""}`,
  };
  return { userId, title: `Order ${orderNo}: ${ORDER_STATUS_LABELS[to]}`, body: (text[to] ?? ORDER_STATUS_LABELS[to]).slice(0, 300), link: `/orders/${orderNo}` };
}
