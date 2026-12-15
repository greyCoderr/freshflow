import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import type request from "supertest";
import { balanceOf, createProduct, makeApp, movementTotals, placeOrderVia, prisma, resetDb, signedInCustomer, signedInStaff } from "./db/helpers.js";

// Patch 0007: point of sale (cash only, BFDC-TBD 08 #5).
type Agent = ReturnType<typeof request.agent>;
const app = makeApp();
beforeEach(resetDb);
afterAll(() => prisma.$disconnect());

const sell = (a: Agent, items: { productId: number; quantity: number }[], amountPaidCentavos: number, o: Record<string, unknown> = {}) =>
  a.post("/api/pos/sales").send({ operationKey: randomUUID(), items, amountPaidCentavos, ...o });
async function expectConsistent(productId: number) {
  const t = await movementTotals(productId);
  expect(t.stored).toEqual(t.fromMovements);
}

describe("access", () => {
  it("SALES and ADMIN may sell; PLANT_STAFF, MEMBERSHIP_HR and CUSTOMER get 403", async () => {
    const p = await createProduct({ stock: 10 });
    for (const role of ["SALES", "ADMIN"] as const) {
      const s = await signedInStaff(app, role);
      expect((await s.agent.get("/api/pos/products")).status).toBe(200);
      expect((await sell(s.agent, [{ productId: p.id, quantity: 1 }], 10_000)).status).toBe(201);
    }
    for (const role of ["PLANT_STAFF", "MEMBERSHIP_HR", "CUSTOMER"] as const) {
      const s = await signedInStaff(app, role);
      expect((await s.agent.get("/api/pos/products")).status).toBe(403);
      expect((await sell(s.agent, [{ productId: p.id, quantity: 1 }], 10_000)).status).toBe(403);
    }
    expect((await balanceOf(p.id)).physicalStock).toBe(8);
  });
});

describe("sale", () => {
  it("prices on the server, snapshots lines, reduces physical stock with POS_SALE_OUT and computes change", async () => {
    const milk = await createProduct({ stock: 10, priceCentavos: 9500, name: "Fresh Milk" });
    const cheese = await createProduct({ stock: 5, priceCentavos: 18000, name: "Soft Cheese" });
    const s = await signedInStaff(app, "SALES");
    const res = await s.agent.post("/api/pos/sales").send({
      operationKey: randomUUID(), amountPaidCentavos: 50_000,
      items: [{ productId: cheese.id, quantity: 1, unitPriceCentavos: 1 }, { productId: milk.id, quantity: 2 }, { productId: milk.id, quantity: 1 }],
      totalCentavos: 1, changeCentavos: 999_999, cashierId: 1,
    });
    expect(res.status).toBe(201);
    expect(res.body.sale.reference).toMatch(/^POS-\d{6}-[2-9A-Z]{5}$/);
    expect(res.body.sale).toMatchObject({ totalCentavos: 3 * 9500 + 18000, amountPaidCentavos: 50_000, changeCentavos: 50_000 - 46_500, paymentMethod: "CASH", cashierName: s.user.fullName });
    expect(res.body.sale.items).toEqual([
      expect.objectContaining({ productId: milk.id, productName: "Fresh Milk", quantity: 3, unitPriceCentavos: 9500, subtotalCentavos: 28500 }),
      expect.objectContaining({ productId: cheese.id, productName: "Soft Cheese", quantity: 1, unitPriceCentavos: 18000, subtotalCentavos: 18000 }),
    ]);
    expect(await balanceOf(milk.id)).toMatchObject({ physicalStock: 7, reservedStock: 0 });
    expect(await balanceOf(cheese.id)).toMatchObject({ physicalStock: 4 });
    const moves = await prisma.stockMovement.findMany({ where: { reference: res.body.sale.reference }, orderBy: { productId: "asc" } });
    expect(moves.map((m) => [m.type, m.productId, m.quantity, m.actorId])).toEqual([["POS_SALE_OUT", milk.id, 3, s.user.id], ["POS_SALE_OUT", cheese.id, 1, s.user.id]]);
    await expectConsistent(milk.id);
    await expectConsistent(cheese.id);

    // Later price edits do not change the sale.
    await prisma.product.update({ where: { id: milk.id }, data: { priceCentavos: 12_000 } });
    const again = await s.agent.get(`/api/pos/sales/${res.body.sale.reference}`);
    expect(again.body.totalCentavos).toBe(46_500);
  });

  it("refuses underpayment and changes nothing; exact cash is fine", async () => {
    const p = await createProduct({ stock: 10, priceCentavos: 9500 });
    const s = await signedInStaff(app, "SALES");
    const res = await sell(s.agent, [{ productId: p.id, quantity: 2 }], 18_999);
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: "underpaid", totalCentavos: 19_000 });
    expect(await prisma.sale.count()).toBe(0);
    expect((await balanceOf(p.id)).physicalStock).toBe(10);
    const ok = await sell(s.agent, [{ productId: p.id, quantity: 2 }], 19_000);
    expect(ok.body.sale.changeCentavos).toBe(0);
  });

  it("out of stock on ANY line rolls back the whole sale; reserved stock is not for the counter", async () => {
    const a = await createProduct({ stock: 10 });
    const b = await createProduct({ stock: 3 });
    const c = await signedInCustomer(app);
    await placeOrderVia(c.agent, [{ productId: b.id, quantity: 2 }]); // b: physical 3, reserved 2, available 1
    const s = await signedInStaff(app, "SALES");
    const res = await sell(s.agent, [{ productId: a.id, quantity: 4 }, { productId: b.id, quantity: 2 }], 1_000_000);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("stock_changed");
    expect(res.body.problems).toEqual([expect.objectContaining({ productId: b.id, requested: 2, available: 1 })]);
    expect(await prisma.sale.count()).toBe(0);
    expect(await prisma.saleItem.count()).toBe(0);
    expect(await prisma.stockMovement.count({ where: { type: "POS_SALE_OUT" } })).toBe(0);
    expect(await balanceOf(a.id)).toMatchObject({ physicalStock: 10 });
    expect(await balanceOf(b.id)).toMatchObject({ physicalStock: 3, reservedStock: 2 });
    const products = await s.agent.get("/api/pos/products");
    expect(products.body.find((x: { id: number }) => x.id === b.id).available).toBe(1);
  });

  it("refuses retired or unknown products and bad input", async () => {
    const p = await createProduct({ stock: 10 });
    const retired = await createProduct({ stock: 10, isActive: false });
    const s = await signedInStaff(app, "SALES");
    expect((await sell(s.agent, [{ productId: retired.id, quantity: 1 }], 100_000)).body.code).toBe("stock_changed");
    expect((await sell(s.agent, [{ productId: 999_999, quantity: 1 }], 100_000)).body.code).toBe("stock_changed");
    for (const items of [[], [{ productId: p.id, quantity: 0 }], [{ productId: p.id, quantity: -1 }], [{ productId: p.id, quantity: 1.5 }]]) {
      expect((await sell(s.agent, items, 100_000)).status).toBe(400);
    }
    expect((await sell(s.agent, [{ productId: p.id, quantity: 1 }], -1)).status).toBe(400);
    expect((await sell(s.agent, [{ productId: p.id, quantity: 1 }], 10.5)).status).toBe(400);
    expect((await sell(s.agent, [{ productId: p.id, quantity: 1 }], 100_000, { operationKey: "nope" })).status).toBe(400);
    expect(await prisma.sale.count()).toBe(0);
  });
});

describe("double submit", () => {
  it("the same operationKey (sent 5 times at once) creates one sale and deducts once", async () => {
    const p = await createProduct({ stock: 10, priceCentavos: 9500 });
    const s = await signedInStaff(app, "SALES");
    const operationKey = randomUUID();
    const all = await Promise.all(Array.from({ length: 5 }, () => sell(s.agent, [{ productId: p.id, quantity: 2 }], 20_000, { operationKey })));
    expect(all.filter((r) => r.status === 201)).toHaveLength(1);
    expect(all.filter((r) => r.status === 200 && r.body.replayed)).toHaveLength(4);
    expect(new Set(all.map((r) => r.body.sale.reference)).size).toBe(1);
    expect(await prisma.sale.count()).toBe(1);
    expect((await balanceOf(p.id)).physicalStock).toBe(8);
    // Another cashier reusing that key is refused.
    const other = await signedInStaff(app, "SALES");
    expect((await sell(other.agent, [{ productId: p.id, quantity: 1 }], 20_000, { operationKey })).body.code).toBe("operation_key_conflict");
    expect((await balanceOf(p.id)).physicalStock).toBe(8);
  });

  it("two counters racing for the last units: stock never goes negative", async () => {
    const p = await createProduct({ stock: 5 });
    const s1 = await signedInStaff(app, "SALES");
    const s2 = await signedInStaff(app, "ADMIN");
    const res = await Promise.all([1, 2, 3, 4, 5, 6].map((i) => sell(i % 2 ? s1.agent : s2.agent, [{ productId: p.id, quantity: 2 }], 100_000)));
    expect(res.filter((r) => r.status === 201)).toHaveLength(2);
    expect(res.filter((r) => r.status === 409)).toHaveLength(4);
    expect(await balanceOf(p.id)).toMatchObject({ physicalStock: 1 });
    await expectConsistent(p.id);
  });
});

describe("daily list", () => {
  it("lists today's sales with count and total; another day is empty", async () => {
    const p = await createProduct({ stock: 10, priceCentavos: 9500 });
    const s = await signedInStaff(app, "SALES");
    await sell(s.agent, [{ productId: p.id, quantity: 1 }], 10_000);
    await sell(s.agent, [{ productId: p.id, quantity: 2 }], 20_000);
    let res = await s.agent.get("/api/pos/sales");
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ count: 2, totalCentavos: 3 * 9500 });
    expect(res.body.sales[0].items[0].quantity).toBe(2); // newest first
    res = await s.agent.get("/api/pos/sales?date=2001-01-01");
    expect(res.body).toMatchObject({ count: 0, totalCentavos: 0, sales: [] });
    expect((await s.agent.get("/api/pos/sales?date=today")).status).toBe(400);
    expect((await s.agent.get("/api/pos/sales/POS-000000-ZZZZZ")).status).toBe(404);
  });
});
