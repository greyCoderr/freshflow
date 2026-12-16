import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import type request from "supertest";
import { createProduct, makeApp, placeOrderVia, prisma, resetDb, signedInCustomer, signedInStaff } from "./db/helpers.js";

// Patch 0008: feedback and concerns.
type Agent = ReturnType<typeof request.agent>;
const app = makeApp();
beforeEach(resetDb);
afterAll(() => prisma.$disconnect());

const submit = (a: Agent, o: Record<string, unknown> = {}) =>
  a.post("/api/concerns").send({ operationKey: randomUUID(), kind: "CONCERN", subject: "Milk was warm", message: "The bottle was warm at pickup.", ...o });
const respond = (a: Agent, id: number, message = "Sorry about that. We checked the chiller.", key = randomUUID()) =>
  a.post(`/api/staff/concerns/${id}/respond`).send({ operationKey: key, message });
const status = (a: Agent, id: number, to: string, key = randomUUID()) => a.post(`/api/staff/concerns/${id}/status`).send({ operationKey: key, to });

describe("customer side", () => {
  it("submits feedback or a concern, optionally tied to an OWN order; lists and reads only their own", async () => {
    const p = await createProduct({ stock: 5 });
    const ana = await signedInCustomer(app);
    const order = await placeOrderVia(ana.agent, [{ productId: p.id, quantity: 1 }]);
    const a = await submit(ana.agent, { orderNo: order.orderNo });
    expect(a.status).toBe(201);
    expect(a.body).toMatchObject({ status: "OPEN", orderNo: order.orderNo, kind: "CONCERN", canReply: true });
    expect((await submit(ana.agent, { kind: "FEEDBACK", subject: "Great cheese" })).status).toBe(201);
    const list = await ana.agent.get("/api/concerns");
    expect(list.body).toHaveLength(2);

    const ben = await signedInCustomer(app);
    expect((await ben.agent.get("/api/concerns")).body).toEqual([]);
    const peek = await ben.agent.get(`/api/concerns/${a.body.id}`);
    const missing = await ben.agent.get("/api/concerns/999999");
    expect(peek.status).toBe(404);
    expect(peek.body).toEqual(missing.body); // same answer as a concern that does not exist
    expect((await ben.agent.post(`/api/concerns/${a.body.id}/reply`).send({ operationKey: randomUUID(), message: "Sneaky reply here" })).status).toBe(404);
    // Ben cannot tie a concern to Ana's order.
    const tie = await submit(ben.agent, { orderNo: order.orderNo });
    expect(tie.status).toBe(400);
    expect(tie.body.fields.orderNo).toBeDefined();
  });

  it("a double submit (same key, sequential and 4 at once) creates one concern; another customer cannot reuse the key", async () => {
    const ana = await signedInCustomer(app);
    const key = randomUUID();
    const first = await submit(ana.agent, { operationKey: key });
    const again = await submit(ana.agent, { operationKey: key });
    expect([first.status, again.status]).toEqual([201, 200]);
    expect(again.body.id).toBe(first.body.id);
    const k2 = randomUUID();
    const many = await Promise.all(Array.from({ length: 4 }, () => submit(ana.agent, { operationKey: k2 })));
    expect(new Set(many.map((r) => r.body.id)).size).toBe(1);
    expect(await prisma.feedbackConcern.count()).toBe(2);
    const ben = await signedInCustomer(app);
    expect((await submit(ben.agent, { operationKey: key })).status).toBe(409);
  });

  it("rejects bad input", async () => {
    const ana = await signedInCustomer(app);
    const r = await submit(ana.agent, { kind: "COMPLAINT", subject: "", message: "hi" });
    expect(r.status).toBe(400);
    expect(Object.keys(r.body.fields).sort()).toEqual(["kind", "message", "subject"]);
  });
});

describe("staff side", () => {
  it("lists Open first (oldest first); SALES may respond; CUSTOMER and PLANT_STAFF get 403 on staff routes", async () => {
    const ana = await signedInCustomer(app);
    const a = (await submit(ana.agent, { subject: "First" })).body;
    const b = (await submit(ana.agent, { subject: "Second" })).body;
    const sales = await signedInStaff(app, "SALES");
    await respond(sales.agent, b.id);
    const list = await sales.agent.get("/api/staff/concerns");
    expect(list.status).toBe(200);
    expect(list.body.concerns.map((c: { id: number }) => c.id)).toEqual([a.id, b.id]);
    expect(list.body.counts).toMatchObject({ OPEN: 1, RESPONDED: 1 });
    for (const role of ["PLANT_STAFF", "MEMBERSHIP_HR", "CUSTOMER"] as const) {
      const s = await signedInStaff(app, role);
      expect((await s.agent.get("/api/staff/concerns")).status).toBe(403);
      expect((await respond(s.agent, a.id)).status).toBe(403);
    }
  });

  it("a response moves Open to Responded through In Review, notifies the customer, and is audited; staff names stay hidden from the customer", async () => {
    const ana = await signedInCustomer(app);
    const c = (await submit(ana.agent)).body;
    const sales = await signedInStaff(app, "SALES");
    const r = await respond(sales.agent, c.id);
    expect(r.status).toBe(200);
    expect(r.body.status).toBe("RESPONDED");
    expect(r.body.history.map((h: { toStatus: string }) => h.toStatus)).toEqual(["OPEN", "IN_REVIEW", "RESPONDED"]);
    expect(r.body.thread[0]).toMatchObject({ fromCustomer: false, author: sales.user.fullName });
    const seen = (await ana.agent.get(`/api/concerns/${c.id}`)).body;
    expect(seen.thread[0]).toMatchObject({ author: "BFDC staff", message: "Sorry about that. We checked the chiller." });
    expect(JSON.stringify(seen)).not.toContain(sales.user.fullName);
    expect(await prisma.notification.count({ where: { userId: ana.user.id } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { action: "concern.responded", targetId: String(c.id) } })).toBe(1);
  });

  it("Responded needs a response: the status route refuses it, and invalid transitions are refused", async () => {
    const ana = await signedInCustomer(app);
    const c = (await submit(ana.agent)).body;
    const sales = await signedInStaff(app, "SALES");
    expect((await status(sales.agent, c.id, "RESPONDED")).status).toBe(400);
    expect((await respond(sales.agent, c.id, "")).status).toBe(400);
    expect((await status(sales.agent, c.id, "RESOLVED")).status).toBe(200);
    const again = await status(sales.agent, c.id, "IN_REVIEW");
    expect(again.status).toBe(409);
    expect(again.body.code).toBe("invalid_transition");
    expect((await respond(sales.agent, c.id)).status).toBe(409); // resolved takes no more responses
    expect(await prisma.auditLog.count({ where: { action: "concern.status_changed", targetId: String(c.id) } })).toBe(1);
  });

  it("the same response key twice (and at once) stores one response; responses cannot be edited or deleted", async () => {
    const ana = await signedInCustomer(app);
    const c = (await submit(ana.agent)).body;
    const sales = await signedInStaff(app, "SALES");
    const key = randomUUID();
    await Promise.all([respond(sales.agent, c.id, "Same answer once", key), respond(sales.agent, c.id, "Same answer once", key), respond(sales.agent, c.id, "Same answer once", key)]);
    expect(await prisma.concernResponse.count({ where: { concernId: c.id } })).toBe(1);
    expect(await prisma.notification.count({ where: { userId: ana.user.id } })).toBe(1);
    const rid = (await prisma.concernResponse.findFirstOrThrow()).id;
    for (const verb of ["put", "patch", "delete"] as const) {
      expect((await sales.agent[verb](`/api/staff/concerns/${c.id}/responses/${rid}`).send({ message: "edited" })).status).toBe(404);
    }
  });

  it("a customer reply to a Responded concern puts it back In Review; no replies once Resolved (BFDC-TBD)", async () => {
    const ana = await signedInCustomer(app);
    const c = (await submit(ana.agent)).body;
    const sales = await signedInStaff(app, "SALES");
    await respond(sales.agent, c.id);
    const reply = await ana.agent.post(`/api/concerns/${c.id}/reply`).send({ operationKey: randomUUID(), message: "It happened again today." });
    expect(reply.status).toBe(200);
    expect(reply.body.status).toBe("IN_REVIEW");
    expect(reply.body.thread.map((t: { fromCustomer: boolean }) => t.fromCustomer)).toEqual([false, true]);
    await status(sales.agent, c.id, "RESOLVED");
    const late = await ana.agent.post(`/api/concerns/${c.id}/reply`).send({ operationKey: randomUUID(), message: "One more thing please" });
    expect(late.status).toBe(409);
    expect(late.body.code).toBe("concern_closed");
  });
});
