import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import type request from "supertest";
import { balanceOf, createProduct, makeApp, movementTotals, placeOrderVia, prisma, resetDb, signedInCustomer, signedInStaff } from "./db/helpers.js";

// Patch 0005: staff order management. Deduction at CONFIRMED (Setting deduct_at, missing = CONFIRMED).
type Agent = ReturnType<typeof request.agent>;
const app = makeApp();
beforeEach(resetDb);
afterAll(() => prisma.$disconnect());

const move = (a: Agent, id: number, to: string, o: Record<string, unknown> = {}) =>
  a.post(`/api/staff/orders/${id}/status`).send({ operationKey: randomUUID(), to, ...o });
const idOf = async (orderNo: string) => (await prisma.order.findUniqueOrThrow({ where: { orderNo } })).id;

async function setup(stock = 10, qty = 3) {
  const p = await createProduct({ stock });
  const c = await signedInCustomer(app);
  const o = await placeOrderVia(c.agent, [{ productId: p.id, quantity: qty }]);
  return { p, c, orderNo: o.orderNo, id: await idOf(o.orderNo) };
}
async function expectConsistent(productId: number) {
  const t = await movementTotals(productId);
  expect(t.stored).toEqual(t.fromMovements);
  expect(t.stored.physical).toBeGreaterThanOrEqual(t.stored.reserved);
  expect(t.stored.reserved).toBeGreaterThanOrEqual(0);
}

describe("access", () => {
  it("SALES, PLANT_STAFF and ADMIN may manage orders; CUSTOMER and MEMBERSHIP_HR get 403", async () => {
    const { id } = await setup();
    for (const role of ["SALES", "PLANT_STAFF", "ADMIN"] as const) {
      const s = await signedInStaff(app, role);
      expect((await s.agent.get("/api/staff/orders")).status).toBe(200);
      expect((await s.agent.get(`/api/staff/orders/${id}`)).status).toBe(200);
    }
    for (const role of ["CUSTOMER", "MEMBERSHIP_HR"] as const) {
      const s = await signedInStaff(app, role);
      expect((await s.agent.get("/api/staff/orders")).status).toBe(403);
      expect((await move(s.agent, id, "CONFIRMED")).status).toBe(403);
    }
    expect((await prisma.order.findUniqueOrThrow({ where: { id } })).status).toBe("NEW");
  });
});

describe("list and detail", () => {
  it("puts New first (oldest first), filters by status and searches by order number or customer name", async () => {
    const p = await createProduct({ stock: 50 });
    const c1 = await signedInCustomer(app);
    const c2 = await signedInCustomer(app);
    const a = await placeOrderVia(c1.agent, [{ productId: p.id, quantity: 1 }]);
    const b = await placeOrderVia(c2.agent, [{ productId: p.id, quantity: 1 }]);
    const c = await placeOrderVia(c1.agent, [{ productId: p.id, quantity: 1 }]);
    const s = await signedInStaff(app, "SALES");
    expect((await move(s.agent, await idOf(c.orderNo), "CONFIRMED")).status).toBe(200);

    let res = await s.agent.get("/api/staff/orders");
    expect(res.body.orders.map((o: { orderNo: string }) => o.orderNo)).toEqual([a.orderNo, b.orderNo, c.orderNo]);
    expect(res.body.counts).toMatchObject({ NEW: 2, CONFIRMED: 1 });

    res = await s.agent.get("/api/staff/orders?status=CONFIRMED");
    expect(res.body.orders.map((o: { orderNo: string }) => o.orderNo)).toEqual([c.orderNo]);
    res = await s.agent.get(`/api/staff/orders?q=${b.orderNo.slice(-5).toLowerCase()}`);
    expect(res.body.orders.map((o: { orderNo: string }) => o.orderNo)).toEqual([b.orderNo]);
    res = await s.agent.get(`/api/staff/orders?q=${encodeURIComponent(c2.user.fullName)}`);
    expect(res.body.orders.map((o: { orderNo: string }) => o.orderNo)).toEqual([b.orderNo]);
    res = await s.agent.get("/api/staff/orders?q=nobody-like-this");
    expect(res.body.orders).toEqual([]);
    expect((await s.agent.get("/api/staff/orders?status=BOGUS")).status).toBe(400);
  });

  it("detail lists only the next steps this user may take", async () => {
    const { id } = await setup();
    const sales = await signedInStaff(app, "SALES");
    const admin = await signedInStaff(app, "ADMIN");
    expect((await sales.agent.get(`/api/staff/orders/${id}`)).body.allowedNext).toEqual(["CONFIRMED", "REJECTED", "CANCELLED"]);
    await move(sales.agent, id, "CONFIRMED");
    // Late cancel needs order.cancel_late (ADMIN by default, BFDC-TBD 08 #6).
    expect((await sales.agent.get(`/api/staff/orders/${id}`)).body.allowedNext).toEqual(["PREPARING"]);
    expect((await admin.agent.get(`/api/staff/orders/${id}`)).body.allowedNext).toEqual(["PREPARING", "CANCELLED"]);
    expect((await sales.agent.get("/api/staff/orders/999999")).status).toBe(404);
  });
});

describe("status changes", () => {
  it("walks the pickup path; deducts at Confirmed exactly once with ORDER_OUT; history has actor and role", async () => {
    const { p, c, id, orderNo } = await setup(10, 3);
    const s = await signedInStaff(app, "PLANT_STAFF");
    let res = await move(s.agent, id, "CONFIRMED");
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: "CONFIRMED", deducted: true, replayed: false });
    expect(await balanceOf(p.id)).toMatchObject({ physicalStock: 7, reservedStock: 0 });
    for (const to of ["PREPARING", "READY_FOR_PICKUP", "COMPLETED"]) expect((await move(s.agent, id, to)).status).toBe(200);
    expect(await balanceOf(p.id)).toMatchObject({ physicalStock: 7, reservedStock: 0 });
    expect(await prisma.stockMovement.count({ where: { reference: orderNo, type: "ORDER_OUT" } })).toBe(1);
    await expectConsistent(p.id);

    const h = await prisma.orderStatusHistory.findMany({ where: { orderId: id }, orderBy: { id: "asc" } });
    expect(h.map((x) => x.toStatus)).toEqual(["NEW", "CONFIRMED", "PREPARING", "READY_FOR_PICKUP", "COMPLETED"]);
    expect(h.slice(1).every((x) => x.actorId === s.user.id && x.actorRole === "PLANT_STAFF")).toBe(true);
    // The customer is told about each step, and sees it in their own view (role only, no staff name).
    expect(await prisma.notification.count({ where: { userId: c.user.id } })).toBe(4);
    const mine = await c.agent.get(`/api/orders/${orderNo}`);
    expect(mine.body.status).toBe("COMPLETED");
    expect(JSON.stringify(mine.body)).not.toContain(s.user.fullName);
    // Completed is terminal.
    expect((await move(s.agent, id, "CANCELLED", { reason: "x" })).body.code).toBe("invalid_transition");
  });

  it("rejects invalid transitions, including Out for Delivery while delivery is disabled", async () => {
    const { id } = await setup();
    const s = await signedInStaff(app, "SALES");
    for (const to of ["PREPARING", "READY_FOR_PICKUP", "COMPLETED", "NEW"]) {
      const res = await move(s.agent, id, to);
      expect(res.status).toBe(409);
      expect(res.body.code).toBe("invalid_transition");
    }
    await move(s.agent, id, "CONFIRMED");
    await move(s.agent, id, "PREPARING");
    expect((await move(s.agent, id, "OUT_FOR_DELIVERY")).body.code).toBe("invalid_transition");
    expect((await move(s.agent, id, "BOGUS")).status).toBe(400);
  });

  it("Reject and Cancel need a reason; reject releases the reservation without touching physical stock", async () => {
    const { p, id, orderNo } = await setup(10, 4);
    const s = await signedInStaff(app, "SALES");
    let res = await move(s.agent, id, "REJECTED");
    expect(res.status).toBe(400);
    expect(res.body.fields.reason).toBeTruthy();
    expect((await move(s.agent, id, "REJECTED", { reason: "   " })).status).toBe(400);
    expect((await move(s.agent, id, "CANCELLED")).status).toBe(400);
    expect(await balanceOf(p.id)).toMatchObject({ physicalStock: 10, reservedStock: 4 });

    res = await move(s.agent, id, "REJECTED", { reason: "Cold storage problem today" });
    expect(res.status).toBe(200);
    expect(await balanceOf(p.id)).toMatchObject({ physicalStock: 10, reservedStock: 0 });
    expect(await prisma.stockMovement.count({ where: { reference: orderNo, type: "RESERVATION_RELEASED" } })).toBe(1);
    expect(res.body.history.at(-1)).toMatchObject({ toStatus: "REJECTED", reason: "Cold storage problem today", actorRole: "SALES" });
    await expectConsistent(p.id);
  });

  it("late cancel (after Confirmed) needs order.cancel_late and returns the deducted stock with ADJUSTMENT_IN", async () => {
    const { p, id, orderNo } = await setup(10, 3);
    const sales = await signedInStaff(app, "SALES");
    const admin = await signedInStaff(app, "ADMIN");
    await move(sales.agent, id, "CONFIRMED");
    let res = await move(sales.agent, id, "CANCELLED", { reason: "Customer called" });
    expect(res.status).toBe(403);
    expect(await balanceOf(p.id)).toMatchObject({ physicalStock: 7, reservedStock: 0 });

    res = await move(admin.agent, id, "CANCELLED", { reason: "Customer called to cancel" });
    expect(res.status).toBe(200);
    expect(await balanceOf(p.id)).toMatchObject({ physicalStock: 10, reservedStock: 0 });
    const ret = await prisma.stockMovement.findMany({ where: { reference: orderNo, type: "ADJUSTMENT_IN" } });
    expect(ret).toHaveLength(1);
    expect(ret[0]!.reason).toMatch(/Returned to stock/);
    expect(await prisma.auditLog.count({ where: { action: "order.status_changed", targetId: String(id) } })).toBe(2);
    await expectConsistent(p.id);
  });

  it("deduct_at = COMPLETED keeps the reservation until completion", async () => {
    await prisma.setting.create({ data: { key: "deduct_at", value: "COMPLETED" } });
    const { p, id } = await setup(10, 2);
    const s = await signedInStaff(app, "SALES");
    for (const to of ["CONFIRMED", "PREPARING", "READY_FOR_PICKUP"]) await move(s.agent, id, to);
    expect(await balanceOf(p.id)).toMatchObject({ physicalStock: 10, reservedStock: 2 });
    await move(s.agent, id, "COMPLETED");
    expect(await balanceOf(p.id)).toMatchObject({ physicalStock: 8, reservedStock: 0 });
    await expectConsistent(p.id);
  });

  it("the same operationKey twice returns the first result and changes nothing more", async () => {
    const { p, id, orderNo } = await setup(10, 3);
    const s = await signedInStaff(app, "SALES");
    const operationKey = randomUUID();
    const r1 = await move(s.agent, id, "CONFIRMED", { operationKey });
    const r2 = await move(s.agent, id, "CONFIRMED", { operationKey });
    expect([r1.status, r2.status, r1.body.replayed, r2.body.replayed]).toEqual([200, 200, false, true]);
    expect(await prisma.stockMovement.count({ where: { reference: orderNo, type: "ORDER_OUT" } })).toBe(1);
    // Reusing that key on another order is refused.
    const other = await setup(10, 1);
    expect((await move(s.agent, other.id, "CONFIRMED", { operationKey })).body.code).toBe("operation_key_conflict");
    expect(await balanceOf(p.id)).toMatchObject({ physicalStock: 7, reservedStock: 0 });
  });
});

describe("concurrency", () => {
  it("two staff confirming at once (different keys) deduct once; the other is told the status moved", async () => {
    const { p, id, orderNo } = await setup(10, 3);
    const a = await signedInStaff(app, "SALES");
    const b = await signedInStaff(app, "PLANT_STAFF");
    const res = await Promise.all([move(a.agent, id, "CONFIRMED"), move(b.agent, id, "CONFIRMED"), move(a.agent, id, "CONFIRMED"), move(b.agent, id, "CONFIRMED")]);
    expect(res.filter((r) => r.status === 200)).toHaveLength(1);
    expect(res.filter((r) => r.status === 409 && r.body.code === "invalid_transition")).toHaveLength(3);
    expect(await prisma.stockMovement.count({ where: { reference: orderNo, type: "ORDER_OUT" } })).toBe(1);
    expect(await balanceOf(p.id)).toMatchObject({ physicalStock: 7, reservedStock: 0 });
    await expectConsistent(p.id);
  });

  it("customer cancelling while staff confirm: exactly one wins and stock stays consistent", async () => {
    for (let round = 0; round < 3; round++) {
      const { p, c, id, orderNo } = await setup(10, 3);
      const s = await signedInStaff(app, "SALES");
      const [conf, canc] = await Promise.all([
        move(s.agent, id, "CONFIRMED"),
        c.agent.post(`/api/orders/${orderNo}/cancel`).send({ operationKey: randomUUID(), reason: "Changed my mind" }),
      ]);
      expect([conf.status, canc.status].filter((x) => x === 200)).toHaveLength(1);
      const o = await prisma.order.findUniqueOrThrow({ where: { id } });
      const b = await balanceOf(p.id);
      if (o.status === "CONFIRMED") expect(b).toMatchObject({ physicalStock: 7, reservedStock: 0 });
      else expect(b).toMatchObject({ physicalStock: 10, reservedStock: 0 });
      await expectConsistent(p.id);
    }
  });

  it("many orders confirmed in parallel on one product never take stock below zero", async () => {
    const p = await createProduct({ stock: 12 });
    const ids: number[] = [];
    for (let i = 0; i < 6; i++) {
      const c = await signedInCustomer(app);
      ids.push(await idOf((await placeOrderVia(c.agent, [{ productId: p.id, quantity: 2 }])).orderNo));
    }
    const s = await signedInStaff(app, "SALES");
    const res = await Promise.all(ids.map((id) => move(s.agent, id, "CONFIRMED")));
    expect(res.every((r) => r.status === 200)).toBe(true);
    expect(await balanceOf(p.id)).toMatchObject({ physicalStock: 0, reservedStock: 0 });
    await expectConsistent(p.id);
  });
});
