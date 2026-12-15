import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { balanceOf, createProduct, makeApp, movementTotals, placeOrderVia, prisma, resetDb, signedInCustomer } from "./db/helpers.js";

// Patch 0004: customer order list, tracking (status history) and cancel while NEW.
const app = makeApp();
beforeEach(resetDb);
afterAll(() => prisma.$disconnect());

const cancel = (agent: ReturnType<typeof import("supertest").agent>, orderNo: string, o: Record<string, unknown> = {}) =>
  agent.post(`/api/orders/${orderNo}/cancel`).send({ operationKey: randomUUID(), reason: "Ordered by mistake", ...o });

describe("my orders", () => {
  it("lists only my own orders, active first, newest first", async () => {
    const p = await createProduct({ stock: 50 });
    const a = await signedInCustomer(app);
    const b = await signedInCustomer(app);
    const first = await placeOrderVia(a.agent, [{ productId: p.id, quantity: 1 }]);
    const second = await placeOrderVia(a.agent, [{ productId: p.id, quantity: 2 }]);
    const third = await placeOrderVia(a.agent, [{ productId: p.id, quantity: 3 }]);
    await placeOrderVia(b.agent, [{ productId: p.id, quantity: 1 }]);
    expect((await cancel(a.agent, third.orderNo)).status).toBe(200); // newest, but now ended

    const res = await a.agent.get("/api/orders");
    expect(res.status).toBe(200);
    expect(res.body.map((o: { orderNo: string }) => o.orderNo)).toEqual([second.orderNo, first.orderNo, third.orderNo]);
    expect(res.body[0]).toMatchObject({ status: "NEW", active: true, itemCount: 2, lines: 1 });
    expect(res.body[2]).toMatchObject({ status: "CANCELLED", active: false });
    expect(JSON.stringify(res.body)).not.toMatch(/customerId|staffNote|actorId/);
  });

  it("an empty list is an empty array, not an error", async () => {
    const a = await signedInCustomer(app);
    const res = await a.agent.get("/api/orders");
    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
  });
});

describe("order tracking", () => {
  it("shows the status history; customer B gets the same 404 for A's order as for a missing one", async () => {
    const p = await createProduct({ stock: 5 });
    const a = await signedInCustomer(app);
    const b = await signedInCustomer(app);
    const o = await placeOrderVia(a.agent, [{ productId: p.id, quantity: 1 }]);

    const mine = await a.agent.get(`/api/orders/${o.orderNo}`);
    expect(mine.status).toBe(200);
    expect(mine.body).toMatchObject({ status: "NEW", cancellable: true });
    expect(mine.body.history).toEqual([expect.objectContaining({ fromStatus: null, toStatus: "NEW", actorRole: "CUSTOMER", reason: null })]);

    const theirs = await b.agent.get(`/api/orders/${o.orderNo}`);
    const missing = await b.agent.get("/api/orders/FF-261215-ZZZZZ");
    expect(theirs.status).toBe(404);
    expect(theirs.body).toEqual(missing.body);
    expect((await b.agent.get("/api/orders/not-an-order")).status).toBe(404);
  });
});

describe("cancel while New", () => {
  it("releases the reserved stock exactly once and records who, why and from which status", async () => {
    const p = await createProduct({ stock: 10 });
    const a = await signedInCustomer(app);
    const o = await placeOrderVia(a.agent, [{ productId: p.id, quantity: 4 }]);
    expect(await balanceOf(p.id)).toMatchObject({ physicalStock: 10, reservedStock: 4 });

    const res = await cancel(a.agent, o.orderNo, { reason: "Changed my mind" });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: "CANCELLED", cancellable: false, replayed: false });
    expect(res.body.history.at(-1)).toMatchObject({ fromStatus: "NEW", toStatus: "CANCELLED", reason: "Changed my mind", actorRole: "CUSTOMER" });

    expect(await balanceOf(p.id)).toMatchObject({ physicalStock: 10, reservedStock: 0 });
    const released = await prisma.stockMovement.findMany({ where: { reference: o.orderNo, type: "RESERVATION_RELEASED" } });
    expect(released).toHaveLength(1);
    expect(released[0]).toMatchObject({ productId: p.id, quantity: 4, actorId: a.user.id });
    const t = await movementTotals(p.id);
    expect(t.stored).toEqual(t.fromMovements);
    // The order is kept, never deleted.
    expect(await prisma.order.count({ where: { orderNo: o.orderNo } })).toBe(1);
  });

  it("the same operationKey twice returns the first result and releases once", async () => {
    const p = await createProduct({ stock: 10 });
    const a = await signedInCustomer(app);
    const o = await placeOrderVia(a.agent, [{ productId: p.id, quantity: 3 }]);
    const operationKey = randomUUID();
    const r1 = await cancel(a.agent, o.orderNo, { operationKey });
    const r2 = await cancel(a.agent, o.orderNo, { operationKey });
    expect([r1.status, r2.status]).toEqual([200, 200]);
    expect([r1.body.replayed, r2.body.replayed]).toEqual([false, true]);
    expect(await prisma.stockMovement.count({ where: { reference: o.orderNo, type: "RESERVATION_RELEASED" } })).toBe(1);
    expect(await prisma.orderStatusHistory.count({ where: { order: { orderNo: o.orderNo }, toStatus: "CANCELLED" } })).toBe(1);
    expect((await balanceOf(p.id)).reservedStock).toBe(0);
  });

  it("five cancels at once (different keys, e.g. two tabs and double clicks) release once", async () => {
    const p = await createProduct({ stock: 10 });
    const a = await signedInCustomer(app);
    const o = await placeOrderVia(a.agent, [{ productId: p.id, quantity: 3 }]);
    const all = await Promise.all(Array.from({ length: 5 }, () => cancel(a.agent, o.orderNo)));
    expect(all.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
    expect(all.filter((r) => r.body.replayed === false)).toHaveLength(1);
    expect(await prisma.stockMovement.count({ where: { reference: o.orderNo, type: "RESERVATION_RELEASED" } })).toBe(1);
    expect(await balanceOf(p.id)).toMatchObject({ physicalStock: 10, reservedStock: 0 });
  });

  it("is refused once the order has left New, and changes nothing", async () => {
    const p = await createProduct({ stock: 10 });
    const a = await signedInCustomer(app);
    const o = await placeOrderVia(a.agent, [{ productId: p.id, quantity: 2 }]);
    await prisma.order.update({ where: { orderNo: o.orderNo }, data: { status: "CONFIRMED" } }); // as if staff confirmed
    const res = await cancel(a.agent, o.orderNo);
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: "not_cancellable", status: "CONFIRMED" });
    expect((await balanceOf(p.id)).reservedStock).toBe(2);
    expect(await prisma.stockMovement.count({ where: { reference: o.orderNo, type: "RESERVATION_RELEASED" } })).toBe(0);
  });

  it("needs a reason and a valid key", async () => {
    const p = await createProduct({ stock: 10 });
    const a = await signedInCustomer(app);
    const o = await placeOrderVia(a.agent, [{ productId: p.id, quantity: 1 }]);
    expect((await cancel(a.agent, o.orderNo, { reason: "" })).status).toBe(400);
    expect((await cancel(a.agent, o.orderNo, { reason: undefined })).status).toBe(400);
    expect((await cancel(a.agent, o.orderNo, { operationKey: "not-a-uuid" })).status).toBe(400);
    expect((await a.agent.get(`/api/orders/${o.orderNo}`)).body.status).toBe("NEW");
  });

  it("customer B cannot cancel A's order (same 404) nor reuse A's cancel key", async () => {
    const p = await createProduct({ stock: 10 });
    const a = await signedInCustomer(app);
    const b = await signedInCustomer(app);
    const oa = await placeOrderVia(a.agent, [{ productId: p.id, quantity: 1 }]);
    const ob = await placeOrderVia(b.agent, [{ productId: p.id, quantity: 1 }]);
    const res = await cancel(b.agent, oa.orderNo);
    expect(res.status).toBe(404);
    expect(res.body.code).toBe("not_found");
    expect((await a.agent.get(`/api/orders/${oa.orderNo}`)).body.status).toBe("NEW");

    const key = randomUUID();
    expect((await cancel(a.agent, oa.orderNo, { operationKey: key })).status).toBe(200);
    const reuse = await cancel(b.agent, ob.orderNo, { operationKey: key });
    expect(reuse.status).toBe(409);
    expect(reuse.body.code).toBe("operation_key_conflict");
    expect(JSON.stringify(reuse.body)).not.toContain(oa.orderNo);
    expect((await b.agent.get(`/api/orders/${ob.orderNo}`)).body.status).toBe("NEW");
  });

  it("released stock can be ordered again by someone else", async () => {
    const p = await createProduct({ stock: 2 });
    const a = await signedInCustomer(app);
    const b = await signedInCustomer(app);
    const o = await placeOrderVia(a.agent, [{ productId: p.id, quantity: 2 }]);
    expect((await b.agent.post("/api/cart/items").send({ productId: p.id, quantity: 1 })).status).toBe(409);
    await cancel(a.agent, o.orderNo);
    await placeOrderVia(b.agent, [{ productId: p.id, quantity: 2 }]);
    expect(await balanceOf(p.id)).toMatchObject({ physicalStock: 2, reservedStock: 2 });
  });
});
