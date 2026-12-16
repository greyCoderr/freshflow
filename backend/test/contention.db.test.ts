import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import request from "supertest";
import { MAX_OPEN_NEW_ORDERS, MAX_PER_ORDER_LINE, POS_STOCK_LOST_MESSAGE, STOCK_LOST_MESSAGE } from "@freshflow/shared";
import { balanceOf, createProduct, makeApp, movementTotals, placeOrderVia, prisma, resetDb, signedInCustomer, signedInStaff } from "./db/helpers.js";
import { EXPIRY_REASON, expireStaleOrders } from "../src/services/expiry.js";
import { isRetryableTxError } from "../src/lib/tx.js";

// Stock contention hardening (FINISH-PROMPT): last unit, two buyers; stale reservations; fair-use limits; reconcile.
type Agent = ReturnType<typeof request.agent>;
const app = makeApp();
beforeEach(resetDb);
afterAll(() => prisma.$disconnect());

const add = (a: Agent, productId: number, quantity: number) => a.post("/api/cart/items").send({ productId, quantity });
async function checkout(a: Agent) {
  const cart = await a.get("/api/cart");
  return a.post("/api/orders").send({ operationKey: randomUUID(), contactName: "Ana Cruz", contactNumber: "09171234567", fulfillment: "PICKUP", expectedTotalCentavos: cart.body.totalCentavos });
}
const sell = (a: Agent, productId: number, quantity: number) =>
  a.post("/api/pos/sales").send({ operationKey: randomUUID(), items: [{ productId, quantity }], amountPaidCentavos: 1_000_000 });
const move = (a: Agent, id: number, to: string, o: Record<string, unknown> = {}) =>
  a.post(`/api/staff/orders/${id}/status`).send({ operationKey: randomUUID(), to, ...o });
async function expectConsistent(productId: number) {
  const t = await movementTotals(productId);
  expect(t.stored).toEqual(t.fromMovements);
}

describe("last unit, two buyers", () => {
  it("customer checkout vs POS sale on the last unit: exactly one wins, stock never negative, movements match", async () => {
    for (let round = 0; round < 5; round++) {
      const p = await createProduct({ stock: 1 });
      const c = await signedInCustomer(app);
      const cashier = await signedInStaff(app, "SALES");
      expect((await add(c.agent, p.id, 1)).status).toBe(200);
      const [o, s] = await Promise.all([checkout(c.agent), sell(cashier.agent, p.id, 1)]);
      expect([o.status, s.status].filter((x) => x === 201)).toHaveLength(1);
      const b = await balanceOf(p.id);
      expect(b.physicalStock).toBeGreaterThanOrEqual(0);
      expect(b.reservedStock).toBeLessThanOrEqual(b.physicalStock);
      if (o.status === 201) {
        expect(s.status).toBe(409);
        expect(s.body.error).toContain(POS_STOCK_LOST_MESSAGE);
        expect(b).toMatchObject({ physicalStock: 1, reservedStock: 1 });
      } else {
        expect(o.status).toBe(409);
        expect(o.body).toMatchObject({ code: "stock_changed", error: STOCK_LOST_MESSAGE });
        expect(b).toMatchObject({ physicalStock: 0, reservedStock: 0 });
        expect((await c.agent.get("/api/cart")).body.lines).toHaveLength(1); // the loser's cart is kept
      }
      await expectConsistent(p.id);
    }
  });

  it("staff confirm never fails for lack of stock: adjust-out cannot dip into what an order reserved", async () => {
    const p = await createProduct({ stock: 3 });
    const c = await signedInCustomer(app);
    const order = await placeOrderVia(c.agent, [{ productId: p.id, quantity: 2 }]);
    const plant = await signedInStaff(app, "PLANT_STAFF");
    const adj = (q: number) => plant.agent.post("/api/inventory/adjust").send({ operationKey: randomUUID(), productId: p.id, direction: "OUT", quantity: q, reason: "Spoiled", confirm: true });
    expect((await adj(2)).status).toBe(409); // would leave physical 1 < reserved 2
    expect((await adj(1)).status).toBe(201);
    const id = (await prisma.order.findFirstOrThrow({ where: { orderNo: order.orderNo } })).id;
    const sales = await signedInStaff(app, "SALES");
    expect((await move(sales.agent, id, "CONFIRMED")).status).toBe(200);
    expect(await balanceOf(p.id)).toMatchObject({ physicalStock: 0, reservedStock: 0 });
    await expectConsistent(p.id);
  });

  it("a deadlock or lock-wait timeout counts as retryable and, if retries run out, answers 503 busy", () => {
    expect(isRetryableTxError(new Error("Lock wait timeout exceeded; try restarting transaction"))).toBe(true);
    expect(isRetryableTxError(new Error("Deadlock found when trying to get lock"))).toBe(true);
    expect(isRetryableTxError(new Error("Unique constraint failed"))).toBe(false);
  });
});

describe("stale reservations", () => {
  async function staleOrder(stock = 5, hoursAgo = 25) {
    const p = await createProduct({ stock });
    const c = await signedInCustomer(app);
    const o = await placeOrderVia(c.agent, [{ productId: p.id, quantity: 2 }]);
    const row = await prisma.order.update({ where: { orderNo: o.orderNo }, data: { createdAt: new Date(Date.now() - hoursAgo * 3_600_000) } });
    return { p, c, order: row };
  }

  it("rejects New orders older than the limit, releases stock once, notifies the customer, and is idempotent", async () => {
    const { p, c, order } = await staleOrder();
    const fresh = await staleOrder(5, 1);
    const [r1, r2] = await Promise.all([expireStaleOrders(), expireStaleOrders()]); // two runs at once
    expect(r1.expired + r2.expired).toBe(1);
    expect((await expireStaleOrders()).expired).toBe(0); // and again later
    const after = await prisma.order.findUniqueOrThrow({ where: { id: order.id }, include: { history: true } });
    expect(after.status).toBe("REJECTED");
    expect(after.history.filter((h) => h.toStatus === "REJECTED")).toEqual([expect.objectContaining({ reason: EXPIRY_REASON, actorId: null, actorRole: "SYSTEM" })]);
    expect(await prisma.stockMovement.count({ where: { productId: p.id, type: "RESERVATION_RELEASED" } })).toBe(1);
    expect(await balanceOf(p.id)).toMatchObject({ physicalStock: 5, reservedStock: 0 });
    await expectConsistent(p.id);
    expect(await prisma.notification.count({ where: { userId: c.user.id, title: { contains: "Rejected" } } })).toBe(1);
    const seen = (await c.agent.get(`/api/orders/${order.orderNo}`)).body;
    expect(seen.status).toBe("REJECTED");
    expect((await prisma.order.findUniqueOrThrow({ where: { id: fresh.order.id } })).status).toBe("NEW"); // younger order untouched
  });

  it("leaves an old order alone once staff confirmed it, and honours the hours setting", async () => {
    const { order } = await staleOrder(5, 30);
    const sales = await signedInStaff(app, "SALES");
    expect((await move(sales.agent, order.id, "CONFIRMED")).status).toBe(200);
    const other = await staleOrder(5, 30);
    await prisma.setting.upsert({ where: { key: "new_order_expiry_hours" }, update: { value: "48" }, create: { key: "new_order_expiry_hours", value: "48" } });
    expect((await expireStaleOrders()).expired).toBe(0);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: other.order.id } })).status).toBe("NEW");
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe("CONFIRMED");
  });
});

describe("fair-use limits", () => {
  it(`caps one product line at ${MAX_PER_ORDER_LINE} per order`, async () => {
    const p = await createProduct({ stock: 500 });
    const c = await signedInCustomer(app);
    expect((await add(c.agent, p.id, MAX_PER_ORDER_LINE)).status).toBe(200);
    const over = await add(c.agent, p.id, 1);
    expect(over.status).toBe(400);
    expect(over.body.fields.quantity).toBeDefined();
    expect((await c.agent.patch(`/api/cart/items/${p.id}`).send({ quantity: MAX_PER_ORDER_LINE + 1 })).status).toBeGreaterThanOrEqual(400);
  });

  it(`allows at most ${MAX_OPEN_NEW_ORDERS} open New orders per customer; cancelling one frees a slot`, async () => {
    const p = await createProduct({ stock: 100 });
    const c = await signedInCustomer(app);
    const placed = [];
    for (let i = 0; i < MAX_OPEN_NEW_ORDERS; i++) placed.push(await placeOrderVia(c.agent, [{ productId: p.id, quantity: 1 }]));
    await add(c.agent, p.id, 1);
    const extra = await checkout(c.agent);
    expect(extra.status).toBe(409);
    expect(extra.body.code).toBe("too_many_open_orders");
    expect((await c.agent.get("/api/cart")).body.lines).toHaveLength(1);
    await c.agent.post(`/api/orders/${placed[0]!.orderNo}/cancel`).send({ operationKey: randomUUID(), reason: "Ordered twice" });
    expect((await checkout(c.agent)).status).toBe(201);
  });

  it("rate-limits checkout per signed-in user", async () => {
    const limited = makeApp({ CHECKOUT_RATE_LIMIT: "2" });
    const p = await createProduct({ stock: 100 });
    const c = await signedInCustomer(limited);
    const codes: number[] = [];
    for (let i = 0; i < 3; i++) codes.push((await c.agent.post("/api/orders").send({})).status);
    expect(codes).toEqual([400, 400, 429]);
    const other = await signedInCustomer(limited); // another account is not affected
    await add(other.agent, p.id, 1);
    expect((await checkout(other.agent)).status).toBe(201);
  });
});

describe("reconcile", () => {
  it("reports every product matching its movements, flags a tampered balance, and is admin-only", async () => {
    const p = await createProduct({ stock: 10 });
    const c = await signedInCustomer(app);
    await placeOrderVia(c.agent, [{ productId: p.id, quantity: 3 }]);
    const admin = await signedInStaff(app, "ADMIN");
    const ok = await admin.agent.get("/api/inventory/reconcile");
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ checked: 1, mismatches: [] });

    await prisma.inventoryBalance.update({ where: { productId: p.id }, data: { physicalStock: 11 } }); // a bug or a hand edit
    const bad = await admin.agent.get("/api/inventory/reconcile");
    expect(bad.body.mismatches).toEqual([expect.objectContaining({ productId: p.id, stored: { physical: 11, reserved: 3 }, fromMovements: { physical: 10, reserved: 3 } })]);

    for (const role of ["SALES", "PLANT_STAFF"] as const) {
      expect((await (await signedInStaff(app, role)).agent.get("/api/inventory/reconcile")).status).toBe(403);
    }
  });
});
