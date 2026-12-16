import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import type request from "supertest";
import { makeApp, prisma, resetDb, signedInStaff } from "./db/helpers.js";

// Patch 0010: human resources. Personal data: only employee.view / employee.manage (RA 10173).
type Agent = ReturnType<typeof request.agent>;
const app = makeApp();
beforeEach(resetDb);
afterAll(() => prisma.$disconnect());

const maria = { fullName: "Maria Reyes", position: "Plant Operator", department: "Processing", contactNumber: "09171234567", dateHired: "2024-03-01" };
const create = (a: Agent, o: Record<string, unknown> = {}) => a.post("/api/employees").send({ operationKey: randomUUID(), ...maria, ...o });
const record = (a: Agent, id: number, o: Record<string, unknown> = {}) =>
  a.post(`/api/employees/${id}/records`).send({ operationKey: randomUUID(), recordType: "Training", description: "Food safety seminar, 1 day", recordDate: "2026-11-20", ...o });
const year = Number(new Intl.DateTimeFormat("en-CA", { year: "numeric", timeZone: "Asia/Manila" }).format(new Date()));

describe("employees", () => {
  it("SALES, PLANT_STAFF and CUSTOMER get 403 on EVERY employee endpoint", async () => {
    const hr = await signedInStaff(app, "MEMBERSHIP_HR");
    const id = (await create(hr.agent)).body.id as number;
    const routes: [method: "get" | "post" | "put" | "delete", path: string, body?: object][] = [
      ["get", "/api/employees"], ["get", "/api/employees?status=ACTIVE"], ["get", "/api/employees/linkable-users"],
      ["get", `/api/employees/${id}`], ["get", "/api/employees/999999"],
      ["post", "/api/employees", { operationKey: randomUUID(), ...maria }],
      ["put", `/api/employees/${id}`, maria],
      ["post", `/api/employees/${id}/status`, { to: "RESIGNED", reason: "x" }],
      ["post", `/api/employees/${id}/records`, { operationKey: randomUUID(), recordType: "Memo", description: "sneaky", recordDate: "2026-01-01" }],
      ["delete", `/api/employees/${id}`],
    ];
    for (const role of ["SALES", "PLANT_STAFF", "CUSTOMER"] as const) {
      const { agent } = await signedInStaff(app, role);
      for (const [m, path, body] of routes) {
        const res = await (body ? agent[m](path).send(body) : agent[m](path));
        expect(`${role} ${m.toUpperCase()} ${path} -> ${res.status}`).toBe(`${role} ${m.toUpperCase()} ${path} -> 403`);
        expect(JSON.stringify(res.body)).not.toContain("Maria");
      }
    }
    // the router stack itself: every route we serve is in the list above (keeps the test honest when routes are added)
    const { employeeRoutes } = await import("../src/routes/employees.js");
    const served = (employeeRoutes() as unknown as { stack: { route?: { path: string; methods: Record<string, boolean> } }[] }).stack
      .filter((l) => l.route).map((l) => `${Object.keys(l.route!.methods)[0]} ${l.route!.path}`);
    expect(served.sort()).toEqual(["get /", "get /:id", "get /linkable-users", "post /", "post /:id/records", "post /:id/status", "put /:id"].sort());
    expect(await prisma.employee.count()).toBe(1);
    expect(await prisma.hrRecord.count()).toBe(0);
  });

  it("HR adds an employee (E-YYYY-0001, audited) and ADMIN can too; 10 at once get distinct numbers; same key = one row", async () => {
    const hr = await signedInStaff(app, "MEMBERSHIP_HR");
    const r = await create(hr.agent);
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ employeeNo: `E-${year}-0001`, status: "ACTIVE", fullName: "Maria Reyes", account: null });
    expect(await prisma.auditLog.count({ where: { action: "employee.created", targetId: String(r.body.id) } })).toBe(1);
    const admin = await signedInStaff(app, "ADMIN");
    expect((await admin.agent.get(`/api/employees/${r.body.id}`)).status).toBe(200);
    const many = await Promise.all(Array.from({ length: 10 }, (_, i) => create(hr.agent, { fullName: `Worker ${i}` })));
    expect(many.map((x) => x.status)).toEqual(Array(10).fill(201));
    expect(new Set(many.map((x) => x.body.employeeNo)).size).toBe(10);
    const key = randomUUID();
    const twice = await Promise.all([create(hr.agent, { operationKey: key, fullName: "Once Only" }), create(hr.agent, { operationKey: key, fullName: "Once Only" })]);
    expect(twice.map((x) => x.status).sort()).toEqual([200, 201]);
    expect(await prisma.employee.count({ where: { fullName: "Once Only" } })).toBe(1);
  });

  it("HR records are append-only: no edit or delete route; corrections are new records; same key = one record", async () => {
    const hr = await signedInStaff(app, "MEMBERSHIP_HR");
    const id = (await create(hr.agent)).body.id as number;
    const first = await record(hr.agent, id);
    expect(first.status).toBe(201);
    const rid = first.body.id as number;
    for (const res of [
      await hr.agent.put(`/api/employees/${id}/records/${rid}`).send({ description: "changed" }),
      await hr.agent.patch(`/api/employees/${id}/records/${rid}`).send({ description: "changed" }),
      await hr.agent.delete(`/api/employees/${id}/records/${rid}`),
      await hr.agent.delete(`/api/employees/${id}`),
    ]) expect(res.status).toBe(404);
    const key = randomUUID();
    const a = await record(hr.agent, id, { operationKey: key, recordType: "Memo", description: "Correction: seminar was 2 days" });
    const b = await record(hr.agent, id, { operationKey: key, recordType: "Memo", description: "Correction: seminar was 2 days" });
    expect([a.status, b.status]).toEqual([201, 200]);
    const detail = (await hr.agent.get(`/api/employees/${id}`)).body;
    expect(detail.records).toHaveLength(2);
    expect(detail.records.find((r: { id: number }) => r.id === rid).description).toBe("Food safety seminar, 1 day");
    expect(detail.records[0].createdBy).toBe(hr.user.fullName);
    // a key from another employee is refused, bad input is a field error, future dates are refused
    const other = (await create(hr.agent, { fullName: "Other Person" })).body.id as number;
    expect((await record(hr.agent, other, { operationKey: key })).status).toBe(409);
    const bad = await record(hr.agent, id, { recordType: "Salary", description: "" });
    expect(bad.status).toBe(400);
    expect(Object.keys(bad.body.fields).sort()).toEqual(["description", "recordType"]);
    expect((await record(hr.agent, id, { recordDate: "2999-01-01" })).body.fields.recordDate).toBeTruthy();
    expect((await record(hr.agent, 999999)).status).toBe(404);
  });

  it("status changes are audited, leave/resign/terminate need a reason, a repeat changes nothing", async () => {
    const hr = await signedInStaff(app, "MEMBERSHIP_HR");
    const id = (await create(hr.agent)).body.id as number;
    expect((await hr.agent.post(`/api/employees/${id}/status`).send({ to: "ON_LEAVE" })).status).toBe(400);
    const leave = await hr.agent.post(`/api/employees/${id}/status`).send({ to: "ON_LEAVE", reason: "Maternity leave" });
    expect(leave.body).toMatchObject({ status: "ON_LEAVE", statusReason: "Maternity leave" });
    await hr.agent.post(`/api/employees/${id}/status`).send({ to: "ON_LEAVE", reason: "again" });
    const back = await hr.agent.post(`/api/employees/${id}/status`).send({ to: "ACTIVE" });
    expect(back.body).toMatchObject({ status: "ACTIVE", statusReason: null });
    expect(await prisma.auditLog.count({ where: { action: "employee.status", targetId: String(id) } })).toBe(2);
    expect((await hr.agent.post(`/api/employees/${id}/status`).send({ to: "FIRED", reason: "x" })).status).toBe(400);
  });

  it("edits list field names only; optional link to a STAFF login, one employee per login", async () => {
    const hr = await signedInStaff(app, "MEMBERSHIP_HR");
    const plant = await signedInStaff(app, "PLANT_STAFF");
    const customer = await signedInStaff(app, "CUSTOMER");
    const e = (await create(hr.agent)).body;
    const linkable = (await hr.agent.get("/api/employees/linkable-users")).body.users.map((u: { id: number }) => u.id);
    expect(linkable).toContain(plant.user.id);
    expect(linkable).not.toContain(customer.user.id);
    const up = await hr.agent.put(`/api/employees/${e.id}`).send({ ...maria, contactNumber: "09998887777", userId: plant.user.id });
    expect(up.status).toBe(200);
    expect(up.body.account).toMatchObject({ id: plant.user.id });
    const log = await prisma.auditLog.findFirstOrThrow({ where: { action: "employee.updated", targetId: String(e.id) } });
    expect(log.summary).toContain("contactNumber");
    expect(log.summary).toContain("linked account");
    expect(log.summary).not.toContain("0999");
    expect((await hr.agent.get("/api/employees/linkable-users")).body.users.map((u: { id: number }) => u.id)).not.toContain(plant.user.id);
    expect((await create(hr.agent, { fullName: "Second", userId: plant.user.id })).status).toBe(409);
    expect((await create(hr.agent, { fullName: "Third", userId: customer.user.id })).status).toBe(400);
    const unlink = await hr.agent.put(`/api/employees/${e.id}`).send({ ...maria, userId: null });
    expect(unlink.body.account).toBeNull();
  });

  it("lists by search, status and department with counts", async () => {
    const hr = await signedInStaff(app, "MEMBERSHIP_HR");
    await create(hr.agent);
    const jose = (await create(hr.agent, { fullName: "Jose Bautista", position: "Driver", department: "Logistics" })).body;
    await hr.agent.post(`/api/employees/${jose.id}/status`).send({ to: "RESIGNED", reason: "Moved to Manila" });
    const by = async (q: string) => (await hr.agent.get(`/api/employees?${q}`)).body;
    expect((await by("q=driver")).employees.map((x: { fullName: string }) => x.fullName)).toEqual(["Jose Bautista"]);
    expect((await by("status=RESIGNED")).employees).toHaveLength(1);
    expect((await by("department=Processing")).employees.map((x: { fullName: string }) => x.fullName)).toEqual(["Maria Reyes"]);
    const all = await by("");
    expect(all.counts).toEqual({ ACTIVE: 1, RESIGNED: 1 });
    expect(all.departments).toEqual(["Logistics", "Processing"]);
    expect((await hr.agent.get("/api/employees?status=FIRED")).status).toBe(400);
  });
});
