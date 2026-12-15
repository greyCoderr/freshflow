import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import type request from "supertest";
import { balanceOf, createProduct, makeApp, movementTotals, placeOrderVia, prisma, resetDb, signedInCustomer, signedInStaff } from "./db/helpers.js";

// Patch 0006: inventory, Stock In / Adjust, movements ledger, raw materials.
type Agent = ReturnType<typeof request.agent>;
const app = makeApp();
beforeEach(resetDb);
afterAll(() => prisma.$disconnect());

const stockIn = (a: Agent, productId: number, quantity: number, o: Record<string, unknown> = {}) =>
  a.post("/api/inventory/stock-in").send({ operationKey: randomUUID(), productId, quantity, reason: "Morning delivery from plant", confirm: true, ...o });
const adjust = (a: Agent, productId: number, direction: "IN" | "OUT", quantity: number, o: Record<string, unknown> = {}) =>
  a.post("/api/inventory/adjust").send({ operationKey: randomUUID(), productId, direction, quantity, reason: "Count correction", confirm: true, ...o });
async function expectConsistent(productId: number) {
  const t = await movementTotals(productId);
  expect(t.stored).toEqual(t.fromMovements);
}

describe("inventory list", () => {
  it("shows physical, reserved, available, reorder level and a Low / Out flag", async () => {
    const ok = await createProduct({ stock: 20, name: "A Milk" });
    const low = await createProduct({ stock: 5, name: "B Cheese" });
    const out = await createProduct({ stock: 2, name: "C Longganisa" });
    await prisma.inventoryBalance.update({ where: { productId: low.id }, data: { reorderLevel: 5 } });
    const c = await signedInCustomer(app);
    await placeOrderVia(c.agent, [{ productId: out.id, quantity: 2 }]);
    const s = await signedInStaff(app, "SALES");
    const res = await s.agent.get("/api/inventory");
    expect(res.status).toBe(200);
    const by = Object.fromEntries(res.body.map((r: { productId: number }) => [r.productId, r]));
    expect(by[ok.id]).toMatchObject({ physical: 20, reserved: 0, available: 20, level: "OK" });
    expect(by[low.id]).toMatchObject({ available: 5, reorderLevel: 5, level: "LOW" });
    expect(by[out.id]).toMatchObject({ physical: 2, reserved: 2, available: 0, level: "OUT" });
  });

  it("SALES may view but not change stock; PLANT_STAFF may; CUSTOMER and MEMBERSHIP_HR may not see it", async () => {
    const p = await createProduct({ stock: 5 });
    const sales = await signedInStaff(app, "SALES");
    const plant = await signedInStaff(app, "PLANT_STAFF");
    expect((await stockIn(sales.agent, p.id, 5)).status).toBe(403);
    expect((await adjust(sales.agent, p.id, "IN", 5)).status).toBe(403);
    expect((await sales.agent.put(`/api/inventory/${p.id}/reorder-level`).send({ reorderLevel: 3 })).status).toBe(403);
    expect((await stockIn(plant.agent, p.id, 5)).status).toBe(201);
    for (const role of ["CUSTOMER", "MEMBERSHIP_HR"] as const) {
      const x = await signedInStaff(app, role);
      expect((await x.agent.get("/api/inventory")).status).toBe(403);
      expect((await x.agent.get("/api/movements")).status).toBe(403);
      expect((await stockIn(x.agent, p.id, 5)).status).toBe(403);
    }
    expect((await balanceOf(p.id)).physicalStock).toBe(10);
  });
});

describe("stock in and adjust", () => {
  it("every change is one movement row with actor, reason and reference; the balance follows the movements", async () => {
    const p = await createProduct({ stock: 10 });
    const s = await signedInStaff(app, "PLANT_STAFF");
    let res = await stockIn(s.agent, p.id, 15, { reference: "DR-0042" });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ replayed: false, movement: { type: "STOCK_IN", quantity: 15, reference: "DR-0042" }, row: { physical: 25 } });
    res = await adjust(s.agent, p.id, "OUT", 4, { reason: "Broken bottles" });
    expect(res.status).toBe(201);
    expect(res.body.movement.reference).toMatch(/^ADJ-\d{6}-[2-9A-Z]{5}$/);
    res = await adjust(s.agent, p.id, "IN", 1);
    expect(res.body.row).toMatchObject({ physical: 22, reserved: 0, available: 22 });

    const moves = await prisma.stockMovement.findMany({ where: { productId: p.id, actorId: s.user.id }, orderBy: { id: "asc" } });
    expect(moves.map((m) => [m.type, m.quantity])).toEqual([["STOCK_IN", 15], ["ADJUSTMENT_OUT", 4], ["ADJUSTMENT_IN", 1]]);
    expect(moves[1]!.reason).toBe("Broken bottles");
    expect(await prisma.auditLog.count({ where: { targetType: "Product", targetId: String(p.id) } })).toBe(3);
    await expectConsistent(p.id);
  });

  it("refuses without confirm, without a reason, and with zero, negative or fractional quantities", async () => {
    const p = await createProduct({ stock: 10 });
    const s = await signedInStaff(app, "PLANT_STAFF");
    for (const bad of [{ confirm: false }, { confirm: undefined }, { reason: "" }, { quantity: 0 }, { quantity: -3 }, { quantity: 1.5 }, { quantity: "5" }, { operationKey: "x" }]) {
      expect((await stockIn(s.agent, p.id, 5, bad)).status).toBe(400);
    }
    expect((await adjust(s.agent, p.id, "SIDEWAYS" as "IN", 1)).status).toBe(400);
    expect((await stockIn(s.agent, 999_999, 5)).status).toBe(404);
    expect((await balanceOf(p.id)).physicalStock).toBe(10);
  });

  it("Adjust OUT cannot take physical stock below what customers have reserved", async () => {
    const p = await createProduct({ stock: 10 });
    const c = await signedInCustomer(app);
    await placeOrderVia(c.agent, [{ productId: p.id, quantity: 7 }]);
    const s = await signedInStaff(app, "PLANT_STAFF");
    let res = await adjust(s.agent, p.id, "OUT", 4);
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: "below_reserved", maxOut: 3, physical: 10, reserved: 7 });
    expect(await balanceOf(p.id)).toMatchObject({ physicalStock: 10, reservedStock: 7 });
    res = await adjust(s.agent, p.id, "OUT", 3);
    expect(res.status).toBe(201);
    expect(res.body.row).toMatchObject({ physical: 7, reserved: 7, available: 0, level: "OUT" });
    expect((await adjust(s.agent, p.id, "OUT", 1)).body.code).toBe("below_reserved");
    await expectConsistent(p.id);
  });

  it("the same operationKey twice records one movement; reusing it elsewhere is refused", async () => {
    const p = await createProduct({ stock: 10 });
    const q = await createProduct({ stock: 10 });
    const s = await signedInStaff(app, "PLANT_STAFF");
    const operationKey = randomUUID();
    const all = await Promise.all([1, 2, 3, 4].map(() => stockIn(s.agent, p.id, 5, { operationKey })));
    expect(all.filter((r) => r.status === 201)).toHaveLength(1);
    expect(all.filter((r) => r.status === 200 && r.body.replayed)).toHaveLength(3);
    expect((await balanceOf(p.id)).physicalStock).toBe(15);
    expect((await stockIn(s.agent, q.id, 5, { operationKey })).body.code).toBe("operation_key_conflict");
    expect((await adjust(s.agent, p.id, "IN", 5, { operationKey })).body.code).toBe("operation_key_conflict");
    expect((await balanceOf(q.id)).physicalStock).toBe(10);
  });

  it("concurrent adjustments and checkouts never break physical >= reserved or the movement totals", async () => {
    const p = await createProduct({ stock: 20 });
    const s = await signedInStaff(app, "PLANT_STAFF");
    const customers = await Promise.all([1, 2, 3, 4].map(() => signedInCustomer(app)));
    for (const c of customers) await c.agent.post("/api/cart/items").send({ productId: p.id, quantity: 3 });
    const jobs = [
      ...Array.from({ length: 6 }, () => adjust(s.agent, p.id, "OUT", 2)),
      ...Array.from({ length: 3 }, () => adjust(s.agent, p.id, "IN", 1)),
      ...customers.map(async (c) => {
        const cart = await c.agent.get("/api/cart");
        return c.agent.post("/api/orders").send({ operationKey: randomUUID(), contactName: "Ana Cruz", contactNumber: "09171234567", fulfillment: "PICKUP", expectedTotalCentavos: cart.body.totalCentavos });
      }),
    ];
    const res = await Promise.all(jobs);
    expect(res.every((r) => [200, 201, 409].includes(r.status))).toBe(true);
    const b = await balanceOf(p.id);
    expect(b.physicalStock).toBeGreaterThanOrEqual(b.reservedStock);
    expect(b.reservedStock).toBeGreaterThanOrEqual(0);
    await expectConsistent(p.id);
  });

  it("a stock-only change is impossible: there is no endpoint that sets numbers directly", async () => {
    const p = await createProduct({ stock: 10 });
    const s = await signedInStaff(app, "ADMIN");
    for (const [m, path] of [["put", `/api/inventory/${p.id}`], ["patch", `/api/inventory/${p.id}`], ["post", "/api/inventory"], ["delete", "/api/movements/1"]] as const) {
      const res = await s.agent[m](path).send({ physicalStock: 999 });
      expect(res.status).toBe(404);
    }
    expect((await balanceOf(p.id)).physicalStock).toBe(10);
  });
});

describe("movements ledger", () => {
  it("lists signed quantities newest first, with filters and pagination", async () => {
    const p = await createProduct({ stock: 10, name: "Fresh Milk" });
    const q = await createProduct({ stock: 5, name: "Soft Cheese" });
    const s = await signedInStaff(app, "PLANT_STAFF");
    await stockIn(s.agent, p.id, 6, { reference: "DR-1" });
    await adjust(s.agent, p.id, "OUT", 2, { reference: "COUNT-1" });
    const c = await signedInCustomer(app);
    const o = await placeOrderVia(c.agent, [{ productId: q.id, quantity: 1 }]);

    const sales = await signedInStaff(app, "SALES");
    let res = await sales.agent.get("/api/movements");
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(5); // 2 openings, stock in, adjust, order reserved
    expect(res.body.rows[0]).toMatchObject({ type: "ORDER_RESERVED", reference: o.orderNo, physicalDelta: 0, reservedDelta: 1 });
    const adj = res.body.rows.find((r: { type: string }) => r.type === "ADJUSTMENT_OUT");
    expect(adj).toMatchObject({ physicalDelta: -2, reservedDelta: 0, actorName: s.user.fullName, actorRole: "PLANT_STAFF", productName: "Fresh Milk" });

    res = await sales.agent.get(`/api/movements?productId=${p.id}&type=STOCK_IN`);
    expect(res.body.rows.map((r: { reference: string }) => r.reference).sort()).toEqual(["DR-1", "TEST-OPENING"]);
    res = await sales.agent.get("/api/movements?reference=COUNT");
    expect(res.body.rows).toHaveLength(1);
    res = await sales.agent.get(`/api/movements?actorId=${s.user.id}`);
    expect(res.body.total).toBe(2);
    res = await sales.agent.get("/api/movements?pageSize=2&page=2");
    expect(res.body).toMatchObject({ total: 5, page: 2, pageSize: 2 });
    expect(res.body.rows).toHaveLength(2);
    const today = new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10);
    expect((await sales.agent.get(`/api/movements?from=${today}&to=${today}`)).body.total).toBe(5);
    expect((await sales.agent.get("/api/movements?from=2001-01-01&to=2001-01-02")).body.total).toBe(0);
    expect((await sales.agent.get("/api/movements?from=yesterday")).status).toBe(400);
    const opts = await sales.agent.get("/api/movements/options");
    expect(opts.body.actors.map((a: { id: number }) => a.id).sort()).toEqual([s.user.id, c.user.id].sort());
  });
});

describe("raw materials", () => {
  it("creates a material at 0, records IN and OUT with reasons, and never goes below 0", async () => {
    const plant = await signedInStaff(app, "PLANT_STAFF");
    const sales = await signedInStaff(app, "SALES");
    let res = await plant.agent.post("/api/materials").send({ name: "Raw milk", unit: "L", reorderLevel: "50" });
    expect(res.status).toBe(201);
    const id = res.body.id;
    expect(res.body).toMatchObject({ quantity: "0.000", level: "OUT" });
    expect((await plant.agent.post("/api/materials").send({ name: "Raw milk", unit: "L" })).status).toBe(409);
    expect((await sales.agent.post("/api/materials").send({ name: "Salt", unit: "kg" })).status).toBe(403);
    expect((await sales.agent.get("/api/materials")).status).toBe(200);

    const mv = (a: Agent, direction: string, quantity: string | number, o: Record<string, unknown> = {}) =>
      a.post(`/api/materials/${id}/movement`).send({ operationKey: randomUUID(), direction, quantity, reason: "Delivery from member farm", ...o });
    res = await mv(plant.agent, "IN", "120.5");
    expect(res.status).toBe(200);
    expect(res.body.material).toMatchObject({ quantity: "120.500", level: "OK" });
    expect((await mv(sales.agent, "IN", 1)).status).toBe(403);
    res = await mv(plant.agent, "OUT", "100.25", { reason: "Pasteurised batch 12" });
    expect(res.body.material).toMatchObject({ quantity: "20.250", level: "LOW" });
    res = await mv(plant.agent, "OUT", "20.251");
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("below_zero");
    for (const bad of ["0", "-1", "1.2345", "abc"]) expect((await mv(plant.agent, "OUT", bad)).status).toBe(400);
    expect((await mv(plant.agent, "OUT", "1", { reason: "" })).status).toBe(400);

    const key = randomUUID();
    await Promise.all([1, 2, 3].map(() => mv(plant.agent, "OUT", "0.25", { operationKey: key })));
    const m = await prisma.rawMaterial.findUniqueOrThrow({ where: { id } });
    expect(m.quantity.toFixed(3)).toBe("20.000");
    expect(await prisma.materialMovement.count({ where: { materialId: id } })).toBe(3);
    const hist = await sales.agent.get(`/api/materials/${id}/movements`);
    expect(hist.body.map((h: { direction: string; quantity: string }) => `${h.direction} ${h.quantity}`)).toEqual(["OUT 0.250", "OUT 100.250", "IN 120.500"]);
  });
});
