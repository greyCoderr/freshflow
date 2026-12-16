import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createUser, makeApp, prisma, resetDb, signedInStaff, signIn, TEST_PASSWORD } from "./db/helpers.js";
import { DB_TEST_ENV } from "./db/test-env.js";

// Patch 0011: admin area (users, roles, audit). Admins can never see or recover passwords.
const app = makeApp();
beforeEach(resetDb);
afterAll(() => prisma.$disconnect());

describe("users", () => {
  it("two admins demoting each other at the same moment: one wins, one admin always remains", async () => {
    const a = await signedInStaff(app, "ADMIN");
    const b = await signedInStaff(app, "ADMIN");
    const both = await Promise.all([a.agent.post(`/api/users/${b.user.id}/role`).send({ role: "SALES" }), b.agent.post(`/api/users/${a.user.id}/role`).send({ role: "SALES" })]);
    const codes = both.map((r) => r.status).sort();
    expect(codes[0]).toBe(200);
    expect([401, 409]).toContain(codes[1]); // 409 last_admin, or 401 when the loser's own session already ended
    expect(await prisma.user.count({ where: { status: "ACTIVE", role: { name: "ADMIN" } } })).toBe(1);
    const survivor = codes[0] === both[0]!.status ? a : b;
    expect((await survivor.agent.post(`/api/users/${survivor.user.id}/role`).send({ role: "SALES" })).body.code).toBe("self_role");
    expect((await survivor.agent.post(`/api/users/${survivor.user.id}/deactivate`)).body.code).toBe("self_deactivate");
  });

  it("refuses to demote or deactivate the last active admin (direct check)", async () => {
    const admin = await signedInStaff(app, "ADMIN");
    const second = await createUser("ADMIN");
    // the actor is a Membership & HR user given user.manage, so `second` can be the only active admin
    const hr = await prisma.role.findUniqueOrThrow({ where: { name: "MEMBERSHIP_HR" } });
    const um = await prisma.permission.findUniqueOrThrow({ where: { code: "user.manage" } });
    await prisma.rolePermission.create({ data: { roleId: hr.id, permissionId: um.id } });
    const hrUser = await signedInStaff(app, "MEMBERSHIP_HR");
    await prisma.user.update({ where: { id: admin.user.id }, data: { status: "INACTIVE" } });
    const demote = await hrUser.agent.post(`/api/users/${second.id}/role`).send({ role: "SALES" });
    expect(demote.status).toBe(409);
    expect(demote.body.code).toBe("last_admin");
    const off = await hrUser.agent.post(`/api/users/${second.id}/deactivate`);
    expect(off.body.code).toBe("last_admin");
  });

  it("role change: audited, ends that user's sessions, new role applies at the next sign-in; customers stay customers", async () => {
    const admin = await signedInStaff(app, "ADMIN");
    const sales = await signedInStaff(app, "SALES");
    expect((await sales.agent.get("/api/employees")).status).toBe(403);
    const r = await admin.agent.post(`/api/users/${sales.user.id}/role`).send({ role: "MEMBERSHIP_HR" });
    expect(r.body).toEqual({ id: sales.user.id, role: "MEMBERSHIP_HR" });
    expect((await sales.agent.get("/api/pos")).status).toBe(401);
    const again = await signIn(app, sales.user.email, TEST_PASSWORD);
    expect((await again.get("/api/employees")).status).toBe(200);
    expect((await again.get("/api/pos")).status).toBe(403);
    const log = await prisma.auditLog.findFirstOrThrow({ where: { action: "user.role_changed", targetId: String(sales.user.id) } });
    expect(log.summary).toBe("role Sales -> Membership & HR; sessions ended");
    const cust = await createUser("CUSTOMER");
    expect((await admin.agent.post(`/api/users/${cust.id}/role`).send({ role: "ADMIN" })).body.code).toBe("customer_role");
    expect((await admin.agent.post(`/api/users/${sales.user.id}/role`).send({ role: "CUSTOMER" })).status).toBe(400);
  });

  it("password reset: temporary password, sessions ended, change forced; no password or hash in any answer or log", async () => {
    const admin = await signedInStaff(app, "ADMIN");
    const plant = await signedInStaff(app, "PLANT_STAFF");
    const before = await prisma.user.findUniqueOrThrow({ where: { id: plant.user.id } });
    const r = await admin.agent.post(`/api/users/${plant.user.id}/reset-password`);
    expect(r.body).toEqual({ ok: true });
    expect((await plant.agent.get("/api/inventory")).status).toBe(401);
    expect((await signIn(app, plant.user.email, TEST_PASSWORD).catch(() => null))).toBeNull(); // old password no longer works
    const tmp = await signIn(app, plant.user.email, DB_TEST_ENV.DEFAULT_PASSWORD);
    expect((await tmp.get("/api/inventory")).body.code).toBe("password_change_required");
    const after = await prisma.user.findUniqueOrThrow({ where: { id: plant.user.id } });
    expect(after.passwordHash).not.toBe(before.passwordHash);
    const list = await admin.agent.get("/api/users");
    const text = JSON.stringify(list.body) + JSON.stringify(r.body) + JSON.stringify(await prisma.auditLog.findMany());
    expect(text).not.toContain(DB_TEST_ENV.DEFAULT_PASSWORD);
    expect(text).not.toContain("passwordHash");
    expect(text).not.toContain(after.passwordHash);
    expect((await admin.agent.post(`/api/users/${admin.user.id}/reset-password`)).body.code).toBe("self_reset");
  });

  it("a deactivated user is blocked on the very next request; list filters work", async () => {
    const admin = await signedInStaff(app, "ADMIN");
    const sales = await signedInStaff(app, "SALES");
    expect((await sales.agent.get("/api/pos/products")).status).not.toBe(401);
    await admin.agent.post(`/api/users/${sales.user.id}/deactivate`);
    expect((await sales.agent.get("/api/pos/products")).status).toBe(401);
    const by = async (q: string) => (await admin.agent.get(`/api/users?${q}`)).body as { id: number }[];
    expect((await by("status=INACTIVE")).map((u) => u.id)).toEqual([sales.user.id]);
    expect((await by("role=ADMIN")).map((u) => u.id)).toEqual([admin.user.id]);
    expect((await by(`q=${encodeURIComponent(sales.user.email)}`)).map((u) => u.id)).toEqual([sales.user.id]);
  });

  it("non-admins get 403 on users, roles and audit", async () => {
    for (const role of ["SALES", "PLANT_STAFF", "MEMBERSHIP_HR", "CUSTOMER"] as const) {
      const { agent, user } = await signedInStaff(app, role);
      for (const res of [
        await agent.get("/api/users"), await agent.post(`/api/users/${user.id}/reset-password`), await agent.post(`/api/users/${user.id}/role`).send({ role: "ADMIN" }),
        await agent.get("/api/roles"), await agent.put("/api/roles/SALES").send({ permissions: ["user.manage"] }),
        await agent.get("/api/audit"), await agent.get("/api/audit/facets"),
      ]) expect(res.status).toBe(403);
    }
  });
});

describe("roles", () => {
  it("edits a role's permissions (audited, applies on the next request); ADMIN is locked; customer rules hold", async () => {
    const admin = await signedInStaff(app, "ADMIN");
    const sales = await signedInStaff(app, "SALES");
    expect((await sales.agent.get("/api/members")).status).toBe(200);
    const roles = (await admin.agent.get("/api/roles")).body.roles as { name: string; permissions: string[]; locked: boolean }[];
    expect(roles.map((x) => x.name)).toEqual(["CUSTOMER", "SALES", "PLANT_STAFF", "MEMBERSHIP_HR", "ADMIN"]);
    const salesPerms = roles.find((x) => x.name === "SALES")!.permissions.filter((p) => p !== "member.view");
    const put = await admin.agent.put("/api/roles/SALES").send({ permissions: [...salesPerms, "audit.view"] });
    expect(put.body).toMatchObject({ added: ["audit.view"], removed: ["member.view"] });
    expect((await sales.agent.get("/api/members")).status).toBe(403); // same session, next request
    expect((await sales.agent.get("/api/audit")).status).toBe(200);
    const log = await prisma.auditLog.findFirstOrThrow({ where: { action: "role.permissions_changed", targetId: "SALES" } });
    expect(log.summary).toBe("added audit.view; removed member.view");
    expect((await admin.agent.put("/api/roles/ADMIN").send({ permissions: [] })).body.code).toBe("admin_locked");
    expect((await admin.agent.get("/api/users")).status).toBe(200); // admin still has everything
    expect((await admin.agent.put("/api/roles/CUSTOMER").send({ permissions: ["order.place", "member.view"] })).body.code).toBe("invalid_permissions");
    expect((await admin.agent.put("/api/roles/SALES").send({ permissions: ["order.place"] })).body.code).toBe("invalid_permissions");
    expect((await admin.agent.put("/api/roles/NOPE").send({ permissions: [] })).status).toBe(400);
    expect((await admin.agent.put("/api/roles/SALES").send({ permissions: ["made.up"] })).status).toBe(400);
    // same request twice changes nothing the second time
    const twice = await admin.agent.put("/api/roles/SALES").send({ permissions: [...salesPerms, "audit.view"] });
    expect(twice.body).toMatchObject({ added: [], removed: [] });
    expect(await prisma.auditLog.count({ where: { action: "role.permissions_changed" } })).toBe(1);
  });
});

describe("audit log", () => {
  it("filters by actor, action, target and date, newest first, in pages of 50", async () => {
    const admin = await signedInStaff(app, "ADMIN");
    const other = await signedInStaff(app, "ADMIN");
    for (let i = 0; i < 55; i++) await prisma.auditLog.create({ data: { actorId: admin.user.id, action: "test.bulk", targetType: "Thing", targetId: String(i) } });
    await prisma.auditLog.create({ data: { actorId: other.user.id, action: "user.created", targetType: "User", targetId: "7", summary: "role=SALES" } });
    await prisma.auditLog.create({ data: { actorId: null, action: "order.rejected", targetType: "Order", targetId: "9", createdAt: new Date("2026-01-05T03:00:00Z") } });
    const page1 = (await admin.agent.get("/api/audit?action=test.")).body;
    expect(page1.entries).toHaveLength(50);
    expect(page1.entries[0].targetId).toBe("54");
    const page2 = (await admin.agent.get(`/api/audit?action=test.&before=${page1.nextBefore}`)).body;
    expect(page2.entries).toHaveLength(5);
    expect(page2.nextBefore).toBeNull();
    expect((await admin.agent.get(`/api/audit?actorId=${other.user.id}`)).body.entries.map((e: { action: string }) => e.action)).toEqual(["user.created"]);
    expect((await admin.agent.get("/api/audit?targetType=User&targetId=7")).body.entries).toHaveLength(1);
    const day = (await admin.agent.get("/api/audit?from=2026-01-05&to=2026-01-05")).body.entries;
    expect(day.map((e: { actorName: string }) => e.actorName)).toEqual(["System"]);
    const facets = (await admin.agent.get("/api/audit/facets")).body;
    expect(facets.actions).toEqual(expect.arrayContaining(["test.bulk", "user.created", "order.rejected"]));
    expect(facets.actors.map((a: { id: number }) => a.id).sort()).toEqual([admin.user.id, other.user.id].sort());
    // read-only: no write routes
    for (const res of [await admin.agent.post("/api/audit").send({}), await admin.agent.delete("/api/audit/1")]) expect(res.status).toBe(404);
  });
});
