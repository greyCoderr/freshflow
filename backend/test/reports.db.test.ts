import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import type request from "supertest";
import { createProduct, makeApp, placeOrderVia, prisma, resetDb, signedInCustomer, signedInStaff } from "./db/helpers.js";

// Patch 0012: dashboard and reports from stored rows only.
type Agent = ReturnType<typeof request.agent>;
const app = makeApp();
beforeEach(resetDb);
afterAll(() => prisma.$disconnect());

const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila" }).format(new Date());
const move = (a: Agent, id: number, to: string) => a.post(`/api/staff/orders/${id}/status`).send({ operationKey: randomUUID(), to });
const sell = (a: Agent, productId: number, quantity: number, paid: number) => a.post("/api/pos/sales").send({ operationKey: randomUUID(), items: [{ productId, quantity }], amountPaidCentavos: paid });

/** 1 completed online order (2 x 85.00), 1 NEW order (1 x 85.00), 1 POS sale (3 x 85.00); milk at 85.00, reorder level 20. */
async function scenario() {
  const milk = await createProduct({ stock: 30, priceCentavos: 8500, name: "Fresh Milk 1L" });
  await prisma.inventoryBalance.update({ where: { productId: milk.id }, data: { reorderLevel: 20 } });
  const sales = await signedInStaff(app, "SALES");
  const c = await signedInCustomer(app);
  const done = await placeOrderVia(c.agent, [{ productId: milk.id, quantity: 2 }]);
  const doneId = (await prisma.order.findUniqueOrThrow({ where: { orderNo: done.orderNo } })).id;
  for (const to of ["CONFIRMED", "PREPARING", "READY_FOR_PICKUP", "COMPLETED"]) expect((await move(sales.agent, doneId, to)).status).toBe(200);
  const waiting = await placeOrderVia(c.agent, [{ productId: milk.id, quantity: 1 }]);
  expect((await sell(sales.agent, milk.id, 3, 30000)).status).toBe(201);
  return { milk, sales, c, done, waiting };
}

describe("dashboard", () => {
  it("shows today's POS and completed-online sales separately, active orders, waiting, low stock, open concerns", async () => {
    const { milk, sales, c, done, waiting } = await scenario();
    await c.agent.post("/api/concerns").send({ operationKey: randomUUID(), kind: "CONCERN", subject: "Warm milk", message: "The bottle was warm." });
    const d = (await sales.agent.get("/api/reports/dashboard")).body;
    expect(d.date).toBe(today);
    expect(d.sales).toEqual({ pos: { count: 1, totalCentavos: 25500 }, online: { count: 1, totalCentavos: 17000 } });
    expect(d.activeOrders.NEW).toBe(1);
    expect(d.waiting.count).toBe(1);
    expect(d.waiting.oldestAt).toBeTruthy();
    // 30 - 2 (completed) - 3 (POS) = 25 physical, 1 reserved -> 24 available, reorder level 20 -> OK
    expect(d.lowStock.count).toBe(0);
    await prisma.inventoryBalance.update({ where: { productId: milk.id }, data: { reorderLevel: 24 } });
    const d2 = (await sales.agent.get("/api/reports/dashboard")).body;
    expect(d2.lowStock.items).toEqual([expect.objectContaining({ name: "Fresh Milk 1L", available: 24, level: "LOW" })]);
    expect(d.openConcerns).toBe(1);
    expect(d.recentOrders.map((o: { orderNo: string }) => o.orderNo)).toEqual([waiting.orderNo, done.orderNo]);
  });

  it("HR sees figures but not the recent-orders list (no order.manage); customers get 403", async () => {
    await scenario();
    const hr = await signedInStaff(app, "MEMBERSHIP_HR");
    const d = (await hr.agent.get("/api/reports/dashboard")).body;
    expect(d.sales.pos.count).toBe(1);
    expect(d.recentOrders).toBeNull();
    expect((await hr.agent.get(`/api/reports/stock?from=${today}&to=${today}`)).status).toBe(403); // stock needs inventory.view
    const cust = await signedInCustomer(app);
    for (const p of ["/api/reports/dashboard", `/api/reports/orders?from=${today}&to=${today}`, `/api/reports/sales.csv?from=${today}&to=${today}`]) {
      expect((await cust.agent.get(p)).status).toBe(403);
    }
  });
});

describe("reports", () => {
  it("orders report: range + status filter + totals; names only for order.manage; CSV matches", async () => {
    const { sales, done } = await scenario();
    const r = (await sales.agent.get(`/api/reports/orders?from=${today}&to=${today}`)).body;
    expect(r.orders).toHaveLength(2);
    expect(r.byStatus).toEqual({ COMPLETED: { count: 1, totalCentavos: 17000 }, NEW: { count: 1, totalCentavos: 8500 } });
    expect(r.orders[0].customer).toBeTruthy();
    expect((await sales.agent.get(`/api/reports/orders?from=${today}&to=${today}&status=COMPLETED`)).body.orders.map((o: { orderNo: string }) => o.orderNo)).toEqual([done.orderNo]);
    expect((await sales.agent.get("/api/reports/orders?from=2001-01-01&to=2001-01-31")).body.orders).toHaveLength(0);
    const hr = await signedInStaff(app, "MEMBERSHIP_HR");
    expect((await hr.agent.get(`/api/reports/orders?from=${today}&to=${today}`)).body.orders[0].customer).toBeUndefined();
    const csv = await sales.agent.get(`/api/reports/orders.csv?from=${today}&to=${today}`);
    expect(csv.headers["content-type"]).toContain("text/csv");
    expect(csv.headers["content-disposition"]).toContain(`freshflow-orders-${today}-to-${today}.csv`);
    const lines = csv.text.replace(/^﻿/, "").trim().split("\r\n");
    expect(lines[0]).toBe("Order no.,Placed (PH time),Status,Fulfillment,Items,Total (PHP),Customer");
    expect(lines).toHaveLength(3);
    expect(lines[1]).toContain("170.00");
  });

  it("sales report: POS on the sale day, online on the completion day, daily totals; CSV", async () => {
    const { sales } = await scenario();
    const r = (await sales.agent.get(`/api/reports/sales?from=${today}&to=${today}`)).body;
    expect(r.totals).toEqual({ posCount: 1, posCentavos: 25500, onlineCount: 1, onlineCentavos: 17000, allCentavos: 42500 });
    expect(r.days).toEqual([{ date: today, posCount: 1, posCentavos: 25500, onlineCount: 1, onlineCentavos: 17000 }]);
    expect(r.lines.map((l: { source: string }) => l.source).sort()).toEqual(["ONLINE", "POS"]);
    const csv = (await sales.agent.get(`/api/reports/sales.csv?from=${today}&to=${today}`)).text.trim().split("\r\n");
    expect(csv).toHaveLength(3);
    expect(csv.some((l) => l.includes("Counter (POS)") && l.endsWith("255.00"))).toBe(true);
  });

  it("stock report: balances plus movements in the range, matching the movement rows", async () => {
    const { sales, milk } = await scenario();
    const r = (await sales.agent.get(`/api/reports/stock?from=${today}&to=${today}`)).body;
    const row = r.products.find((p: { id: number }) => p.id === milk.id);
    expect(row).toMatchObject({ physical: 25, reserved: 1, available: 24, in: 30, soldPos: 3, soldOnline: 2, adjustedOut: 0, level: "OK" });
    const old = (await sales.agent.get("/api/reports/stock?from=2001-01-01&to=2001-01-02")).body.products.find((p: { id: number }) => p.id === milk.id);
    expect(old).toMatchObject({ physical: 25, in: 0, soldPos: 0 });
  });

  it("validates ranges and neutralises formula-looking cells in CSV", async () => {
    const { sales, c, milk } = await scenario();
    for (const q of ["", "from=2026-02-01&to=2026-01-01", "from=2024-01-01&to=2026-01-01", "from=yesterday&to=today"]) {
      expect((await sales.agent.get(`/api/reports/sales?${q}`)).status).toBe(400);
    }
    // a customer name that looks like a spreadsheet formula
    await prisma.order.updateMany({ data: { contactName: "=HYPERLINK(\"http://x\")" } });
    const csv = (await sales.agent.get(`/api/reports/orders.csv?from=${today}&to=${today}`)).text;
    expect(csv).toContain(`"'=HYPERLINK(""http://x"")"`);
    expect(csv).not.toMatch(/,=HYPERLINK/);
    void c; void milk;
  });
});
