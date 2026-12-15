import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import request from "supertest";
import { balanceOf, makeApp, placeOrderVia, prisma, resetDb, signedInCustomer, signedInStaff } from "./db/helpers.js";

// Admin products: add, edit, retire / restore. Stock only through Stock In; past orders keep their price snapshot.
const app = makeApp();
beforeEach(resetDb);
afterAll(() => prisma.$disconnect());

const milk = { name: "Chocolate Milk", category: "Dairy", unit: "500 mL bottle", description: "Chocolate-flavored fresh milk.", priceCentavos: 6500, reorderLevel: 10 };

describe("admin products", () => {
  it("ADMIN adds a product at 0 stock with no movement; it shows in the shop, then Stock In makes it orderable", async () => {
    const a = await signedInStaff(app, "ADMIN");
    const res = await a.agent.post("/api/staff/products").send(milk);
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ name: "Chocolate Milk", priceCentavos: 6500, isActive: true, physical: 0, available: 0, reorderLevel: 10, level: "OUT" });
    const id = res.body.id as number;
    expect(await prisma.stockMovement.count({ where: { productId: id } })).toBe(0);
    expect(await prisma.auditLog.count({ where: { action: "product.created", targetId: String(id) } })).toBe(1);

    const shop = await request(app).get("/api/products");
    expect(shop.body.find((p: { id: number }) => p.id === id)).toMatchObject({ name: "Chocolate Milk", available: 0 });

    const si = await a.agent.post("/api/inventory/stock-in").send({ operationKey: randomUUID(), productId: id, quantity: 12, reason: "First batch", confirm: true });
    expect(si.status).toBe(201);
    expect((await balanceOf(id)).physicalStock).toBe(12);
    const c = await signedInCustomer(app);
    const order = await placeOrderVia(c.agent, [{ productId: id, quantity: 2 }]);
    expect(order.status).toBe("NEW");
  });

  it("only product.manage may add or edit: SALES, PLANT_STAFF and CUSTOMER get 403 and nothing is written", async () => {
    for (const role of ["SALES", "PLANT_STAFF", "MEMBERSHIP_HR"] as const) {
      const s = await signedInStaff(app, role);
      expect((await s.agent.post("/api/staff/products").send({ ...milk, name: `Sneaky ${role}` })).status).toBe(403);
    }
    const c = await signedInCustomer(app);
    expect((await c.agent.post("/api/staff/products").send({ ...milk, name: "Sneaky customer" })).status).toBe(403);
    expect(await prisma.product.count({ where: { name: { startsWith: "Sneaky" } } })).toBe(0);
  });

  it("rejects bad input: no price, fractional centavos, unsafe image link, duplicate name (any case)", async () => {
    const a = await signedInStaff(app, "ADMIN");
    expect((await a.agent.post("/api/staff/products").send({ ...milk, priceCentavos: 0 })).status).toBe(400);
    expect((await a.agent.post("/api/staff/products").send({ ...milk, priceCentavos: 65.5 })).status).toBe(400);
    const bad = await a.agent.post("/api/staff/products").send({ ...milk, imageUrl: "javascript:alert(1)" });
    expect(bad.status).toBe(400);
    expect(bad.body.fields.imageUrl).toBeDefined();
    expect((await a.agent.post("/api/staff/products").send({ ...milk, imageUrl: "/images/choco.jpg" })).status).toBe(201);
    const dup = await a.agent.post("/api/staff/products").send({ ...milk, name: "chocolate milk" });
    expect(dup.status).toBe(409);
    expect(dup.body.fields.name).toBeDefined();
    expect(await prisma.product.count()).toBe(1);
  });

  it("ignores any stock sent with a new product (stock changes only through movements)", async () => {
    const a = await signedInStaff(app, "ADMIN");
    const res = await a.agent.post("/api/staff/products").send({ ...milk, physicalStock: 500, stock: 500 });
    expect(res.status).toBe(201);
    expect((await balanceOf(res.body.id)).physicalStock).toBe(0);
  });

  it("a price edit applies to new orders only; the earlier order keeps its snapshot and total", async () => {
    const a = await signedInStaff(app, "ADMIN");
    const id = (await a.agent.post("/api/staff/products").send(milk)).body.id as number;
    await a.agent.post("/api/inventory/stock-in").send({ operationKey: randomUUID(), productId: id, quantity: 10, reason: "First batch", confirm: true });
    const c = await signedInCustomer(app);
    const first = await placeOrderVia(c.agent, [{ productId: id, quantity: 2 }]);
    expect(first.totalCentavos).toBe(13000);

    const edit = await a.agent.put(`/api/staff/products/${id}`).send({ ...milk, reorderLevel: undefined, priceCentavos: 7000 });
    expect(edit.status).toBe(200);
    expect(edit.body.priceCentavos).toBe(7000);
    const log = await prisma.auditLog.findFirstOrThrow({ where: { action: "product.updated", targetId: String(id) } });
    expect(log.summary).toContain("₱65.00 -> ₱70.00");

    const old = await prisma.order.findFirstOrThrow({ where: { orderNo: first.orderNo }, include: { items: true } });
    expect(old.totalCentavos).toBe(13000);
    expect(old.items[0]!.unitPriceCentavos).toBe(6500);
    const second = await placeOrderVia(c.agent, [{ productId: id, quantity: 1 }]);
    expect(second.totalCentavos).toBe(7000);
  });

  it("retire hides the product from the shop and POS and refuses it in the cart; restore brings it back; never deleted", async () => {
    const a = await signedInStaff(app, "ADMIN");
    const id = (await a.agent.post("/api/staff/products").send(milk)).body.id as number;
    await a.agent.post("/api/inventory/stock-in").send({ operationKey: randomUUID(), productId: id, quantity: 5, reason: "First batch", confirm: true });

    const ret = await a.agent.post(`/api/staff/products/${id}/retire`);
    expect(ret.status).toBe(200);
    expect(ret.body.isActive).toBe(false);
    expect((await request(app).get("/api/products")).body.some((p: { id: number }) => p.id === id)).toBe(false);
    expect((await a.agent.get("/api/pos/products")).body.some((p: { id: number }) => p.id === id)).toBe(false);
    const c = await signedInCustomer(app);
    expect((await c.agent.post("/api/cart/items").send({ productId: id, quantity: 1 })).status).toBe(409);
    // Still listed for admins and in Inventory, with its stock intact.
    expect((await a.agent.get("/api/staff/products")).body.find((p: { id: number }) => p.id === id)).toMatchObject({ isActive: false, physical: 5 });

    expect((await a.agent.post(`/api/staff/products/${id}/restore`)).body.isActive).toBe(true);
    expect((await request(app).get("/api/products")).body.some((p: { id: number }) => p.id === id)).toBe(true);
    expect((await a.agent.delete(`/api/staff/products/${id}`)).status).toBe(404);
    expect(await prisma.product.count({ where: { id } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { targetId: String(id), action: { in: ["product.retired", "product.restored"] } } })).toBe(2);
  });

  it("editing or retiring a missing product answers 404", async () => {
    const a = await signedInStaff(app, "ADMIN");
    expect((await a.agent.put("/api/staff/products/999999").send(milk)).status).toBe(404);
    expect((await a.agent.post("/api/staff/products/999999/retire")).status).toBe(404);
  });
});
