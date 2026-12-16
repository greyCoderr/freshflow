import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import type request from "supertest";
import { makeApp, prisma, resetDb, signedInCustomer, signedInStaff } from "./db/helpers.js";

// Patch 0009: membership profiling.
type Agent = ReturnType<typeof request.agent>;
const app = makeApp();
beforeEach(resetDb);
afterAll(() => prisma.$disconnect());

const juan = { fullName: "Juan Dela Cruz", address: "San Isidro, Sipocot", contactNumber: "09171234567", membershipType: "Farmer-Member" };
const register = (a: Agent, o: Record<string, unknown> = {}) => a.post("/api/members").send({ operationKey: randomUUID(), ...juan, ...o });
const apply = (a: Agent, o: Record<string, unknown> = {}) => a.post("/api/membership").send({ operationKey: randomUUID(), ...juan, ...o });
const year = Number(new Intl.DateTimeFormat("en-CA", { year: "numeric", timeZone: "Asia/Manila" }).format(new Date()));

describe("members", () => {
  it("Membership/HR registers a walk-in member (Active, M-YYYY-0001), audited; SALES may view but not manage", async () => {
    const hr = await signedInStaff(app, "MEMBERSHIP_HR");
    const r = await register(hr.agent);
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ memberNo: `M-${year}-0001`, status: "ACTIVE", fullName: "Juan Dela Cruz", hasAccount: false });
    expect(await prisma.auditLog.count({ where: { action: "member.registered", targetId: String(r.body.id) } })).toBe(1);

    const sales = await signedInStaff(app, "SALES");
    expect((await sales.agent.get("/api/members")).body.members).toHaveLength(1);
    expect((await sales.agent.get(`/api/members/${r.body.id}`)).status).toBe(200);
    expect((await register(sales.agent, { fullName: "Sneaky Sales" })).status).toBe(403);
    expect((await sales.agent.put(`/api/members/${r.body.id}`).send({ ...juan, membershipDate: "2026-01-01" })).status).toBe(403);
    expect((await sales.agent.post(`/api/members/${r.body.id}/status`).send({ to: "INACTIVE", reason: "x" })).status).toBe(403);
    for (const role of ["PLANT_STAFF", "CUSTOMER"] as const) {
      expect((await (await signedInStaff(app, role)).agent.get("/api/members")).status).toBe(403);
    }
  });

  it("member numbers stay unique when 10 are registered at once", async () => {
    const hr = await signedInStaff(app, "MEMBERSHIP_HR");
    const res = await Promise.all(Array.from({ length: 10 }, (_, i) => register(hr.agent, { fullName: `Farmer ${i}`, contactNumber: `0917000000${i}` })));
    expect(res.map((r) => r.status)).toEqual(Array(10).fill(201));
    const nos = res.map((r) => r.body.memberNo).sort();
    expect(new Set(nos).size).toBe(10);
    expect(nos[9]).toBe(`M-${year}-0010`);
  });

  it("warns on a possible duplicate (same name and contact), allows it once confirmed; same key twice = one member", async () => {
    const hr = await signedInStaff(app, "MEMBERSHIP_HR");
    await register(hr.agent);
    const dup = await register(hr.agent);
    expect(dup.status).toBe(409);
    expect(dup.body.code).toBe("possible_duplicate");
    expect(dup.body.duplicates).toHaveLength(1);
    const key = randomUUID();
    const ok = await register(hr.agent, { operationKey: key, confirmDuplicate: true });
    const again = await register(hr.agent, { operationKey: key, confirmDuplicate: true });
    expect([ok.status, again.status]).toEqual([201, 200]);
    expect(await prisma.member.count()).toBe(2);
  });

  it("edits are audited with field names only; deactivate needs a reason; never deleted", async () => {
    const hr = await signedInStaff(app, "MEMBERSHIP_HR");
    const m = (await register(hr.agent)).body;
    const up = await hr.agent.put(`/api/members/${m.id}`).send({ ...juan, address: "New address, Libmanan", membershipDate: m.membershipDate });
    expect(up.status).toBe(200);
    const log = await prisma.auditLog.findFirstOrThrow({ where: { action: "member.updated", targetId: String(m.id) } });
    expect(log.summary).toContain("changed address");
    expect(log.summary).not.toContain("Libmanan");
    expect((await hr.agent.post(`/api/members/${m.id}/status`).send({ to: "INACTIVE" })).status).toBe(400);
    const off = await hr.agent.post(`/api/members/${m.id}/status`).send({ to: "INACTIVE", reason: "Moved away" });
    expect(off.body).toMatchObject({ status: "INACTIVE", statusReason: "Moved away" });
    expect((await hr.agent.delete(`/api/members/${m.id}`)).status).toBe(404);
    const detail = (await hr.agent.get(`/api/members/${m.id}`)).body;
    expect(detail.history.map((h: { action: string }) => h.action)).toEqual(["member.deactivated", "member.updated", "member.registered"]);
  });

  it("searches by name, number, status and type", async () => {
    const hr = await signedInStaff(app, "MEMBERSHIP_HR");
    await register(hr.agent);
    await register(hr.agent, { fullName: "Maria Santos", contactNumber: "09181234567", membershipType: "Cooperative" });
    const by = async (q: string) => (await hr.agent.get(`/api/members?${q}`)).body.members.map((m: { fullName: string }) => m.fullName);
    expect(await by("q=maria")).toEqual(["Maria Santos"]);
    expect(await by(`q=M-${year}-0001`)).toEqual(["Juan Dela Cruz"]);
    expect(await by("type=Cooperative")).toEqual(["Maria Santos"]);
    expect(await by("status=PENDING")).toEqual([]);
    expect(await by("q=nobody")).toEqual([]);
  });
});

describe("customer application", () => {
  it("a customer applies (Pending), sees only their own application, and learns the outcome", async () => {
    const ana = await signedInCustomer(app);
    expect((await ana.agent.get("/api/membership")).body).toEqual({ application: null });
    const a = await apply(ana.agent, { fullName: "Ana Cruz" });
    expect(a.status).toBe(201);
    expect(a.body.application).toMatchObject({ status: "PENDING", hasAccount: true });
    expect((await apply(ana.agent)).status).toBe(409); // already waiting
    expect((await ana.agent.get("/api/members")).status).toBe(403); // never the member list

    const ben = await signedInCustomer(app);
    expect((await ben.agent.get("/api/membership")).body).toEqual({ application: null });

    const hr = await signedInStaff(app, "MEMBERSHIP_HR");
    const ok = await hr.agent.post(`/api/members/${a.body.application.id}/status`).send({ to: "ACTIVE" });
    expect(ok.body.status).toBe("ACTIVE");
    expect(await prisma.auditLog.count({ where: { action: "member.approved" } })).toBe(1);
    expect((await ana.agent.get("/api/membership")).body.application.status).toBe("ACTIVE");
    expect(await prisma.notification.count({ where: { userId: ana.user.id } })).toBe(1);
  });

  it("an Inactive applicant sees the reason and may apply again; the same apply key twice at once makes one application", async () => {
    const ana = await signedInCustomer(app);
    const key = randomUUID();
    const [x, y] = await Promise.all([apply(ana.agent, { operationKey: key }), apply(ana.agent, { operationKey: key })]);
    expect([x.status, y.status].sort()).toEqual([200, 201]);
    expect(await prisma.member.count()).toBe(1);
    const hr = await signedInStaff(app, "MEMBERSHIP_HR");
    await hr.agent.post(`/api/members/${x.body.application.id}/status`).send({ to: "INACTIVE", reason: "Incomplete address" });
    expect((await ana.agent.get("/api/membership")).body.application).toMatchObject({ status: "INACTIVE", statusReason: "Incomplete address" });
    const again = await apply(ana.agent, { address: "Purok 3, San Isidro, Sipocot" });
    expect(again.status).toBe(201);
    expect(again.body.application).toMatchObject({ status: "PENDING", memberNo: x.body.application.memberNo });
  });

  it("rejects bad input and staff accounts without a customer profile", async () => {
    const ana = await signedInCustomer(app);
    const bad = await apply(ana.agent, { contactNumber: "12345", membershipType: "Gold" });
    expect(bad.status).toBe(400);
    expect(Object.keys(bad.body.fields).sort()).toEqual(["contactNumber", "membershipType"]);
    const admin = await signedInStaff(app, "ADMIN");
    expect((await admin.agent.get("/api/membership")).body).toEqual({ application: null });
    expect((await apply(admin.agent)).status).toBe(403);
  });
});
