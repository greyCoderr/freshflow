import bcrypt from "bcryptjs";
import request from "supertest";
import type { Express } from "express";
import { MOVEMENT_EFFECT, type MovementType, type RoleName } from "@freshflow/shared";
import { randomUUID } from "node:crypto";
import { prisma } from "../../src/db.js";
import { createApp } from "../../src/app.js";
import { loadEnv } from "../../src/env.js";
import { seedRolesAndPermissions } from "../../src/lib/access-seed.js";

export { prisma };
/** The app on the test env; `o` overrides single settings (e.g. a low CHECKOUT_RATE_LIMIT). */
export const makeApp = (o: Record<string, string> = {}): Express => createApp(loadEnv({ ...process.env, ...o }));
export const TEST_PASSWORD = "Correct-Horse-9";

/** Empties every table except Prisma's migration history, then re-seeds roles and permissions. */
export async function resetDb() {
  const db = (await prisma.$queryRaw<{ db: string }[]>`SELECT DATABASE() AS db`)[0]?.db ?? "";
  if (!/_test$/.test(db)) throw new Error(`resetDb refused: connected to "${db}", not a *_test database`);
  await prisma.$transaction(async (tx) => {
    const tables = await tx.$queryRaw<{ t: string }[]>`
      SELECT table_name AS t FROM information_schema.tables
      WHERE table_schema = DATABASE() AND table_type = 'BASE TABLE' AND table_name <> '_prisma_migrations'`;
    // Same connection for the whole transaction, so the FK switch applies to these deletes only.
    await tx.$executeRawUnsafe("SET FOREIGN_KEY_CHECKS = 0");
    for (const { t } of tables) await tx.$executeRawUnsafe(`DELETE FROM \`${t.replace(/`/g, "")}\``);
    await tx.$executeRawUnsafe("SET FOREIGN_KEY_CHECKS = 1");
  }, { timeout: 30_000 });
  await seedRolesAndPermissions(prisma);
}

let seq = 0;
export async function createUser(role: RoleName, o: { password?: string; status?: "ACTIVE" | "INACTIVE"; mustChangePassword?: boolean } = {}) {
  const n = ++seq;
  const tag = `${role.toLowerCase()}${n}${Math.random().toString(36).slice(2, 7)}`;
  const password = o.password ?? TEST_PASSWORD;
  const r = await prisma.role.findUniqueOrThrow({ where: { name: role } });
  const u = await prisma.user.create({
    data: {
      roleId: r.id, fullName: `Test ${role} ${n}`, email: `${tag}@test.local`, username: tag,
      passwordHash: await bcrypt.hash(password, 4), // low cost keeps tests fast; compare works on any cost
      status: o.status ?? "ACTIVE", mustChangePassword: o.mustChangePassword ?? false,
      ...(role === "CUSTOMER" ? { customer: { create: { contactNumber: "09171234567" } } } : {}),
    },
  });
  return { ...u, password };
}

/** A cookie-keeping client signed in as the given account. */
export async function signIn(app: Express, identifier: string, password: string) {
  const agent = request.agent(app);
  const res = await agent.post("/api/auth/login").send({ identifier, password });
  if (res.status !== 200) throw new Error(`signIn(${identifier}) failed: ${res.status} ${JSON.stringify(res.body)}`);
  return agent;
}

let productSeq = 0;
/** A sellable product with an opening balance written as a STOCK_IN movement (stock only changes through movements). */
export async function createProduct(o: { stock: number; priceCentavos?: number; isActive?: boolean; name?: string }) {
  const n = ++productSeq;
  return prisma.product.create({
    data: {
      name: o.name ?? `Test Product ${n}`, category: "Dairy", unit: "1 L bottle", priceCentavos: o.priceCentavos ?? 9500, isActive: o.isActive ?? true,
      balance: { create: { physicalStock: o.stock, reservedStock: 0, reorderLevel: 0 } },
      ...(o.stock > 0 ? { movements: { create: { type: "STOCK_IN", quantity: o.stock, reference: "TEST-OPENING", reason: "Test opening balance" } } } : {}),
    },
  });
}

/** A signed-in customer agent. */
export async function signedInCustomer(app: Express) {
  const u = await createUser("CUSTOMER");
  return { user: u, agent: await signIn(app, u.email, TEST_PASSWORD) };
}

type Agent = ReturnType<typeof request.agent>;

/** Fills the customer's cart and places a pickup order through the real API. Returns the order body. */
export async function placeOrderVia(agent: Agent, lines: { productId: number; quantity: number }[]) {
  for (const l of lines) {
    const r = await agent.post("/api/cart/items").send(l);
    if (r.status !== 200) throw new Error(`add to cart failed: ${r.status} ${JSON.stringify(r.body)}`);
  }
  const cart = await agent.get("/api/cart");
  const res = await agent.post("/api/orders").send({
    operationKey: randomUUID(), contactName: "Ana Cruz", contactNumber: "09171234567", fulfillment: "PICKUP",
    expectedTotalCentavos: cart.body.totalCentavos,
  });
  if (res.status !== 201) throw new Error(`checkout failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body as { orderNo: string; status: string; totalCentavos: number };
}

export const balanceOf = (productId: number) => prisma.inventoryBalance.findUniqueOrThrow({ where: { productId } });

/** Stock only changes through movements: replaying every movement must give the stored balance exactly. */
export async function movementTotals(productId: number) {
  const moves = await prisma.stockMovement.findMany({ where: { productId } });
  let physical = 0, reserved = 0;
  for (const m of moves) {
    const e = MOVEMENT_EFFECT[m.type as MovementType];
    physical += e.physical * m.quantity; reserved += e.reserved * m.quantity;
  }
  const b = await balanceOf(productId);
  return { fromMovements: { physical, reserved }, stored: { physical: b.physicalStock, reserved: b.reservedStock } };
}

/** A signed-in staff agent of the given role. */
export async function signedInStaff(app: Express, role: RoleName) {
  const u = await createUser(role);
  return { user: u, agent: await signIn(app, u.email, TEST_PASSWORD) };
}
