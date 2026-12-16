import { EMPLOYMENT_STATUS_LABELS, STAFF_ROLES, type EmploymentStatus, type employeeCreateSchema, type employeeUpdateSchema, type hrRecordCreateSchema } from "@freshflow/shared";
import type { z } from "zod";
import type { Prisma } from "../generated/prisma/index.js";
import { prisma } from "../db.js";
import { HttpError } from "../lib/http.js";
import { audit } from "../lib/audit.js";
import { ensureSequence, formatNumber, nextInSequence, phToday, phYear } from "../lib/sequence.js";
import { isUniqueViolation, STOCK_TX, withTxRetry } from "../lib/tx.js";

// 0010: human resources (docs/09). Personal data: employee.view to read, employee.manage to change (RA 10173).
// Employees are never deleted (status instead). HR records are append-only: a correction is a new record.
type Tx = Prisma.TransactionClient;
type Row = Prisma.EmployeeGetPayload<{ include: { user: { select: { id: true; fullName: true; username: true; email: true } } } }>;
export interface Actor { id: number }

const withUser = { user: { select: { id: true, fullName: true, username: true, email: true } } } as const;
const notFound = () => new HttpError(404, "We could not find that employee.", "not_found");
const day = (d: Date) => d.toISOString().slice(0, 10);
const NEEDS_REASON: readonly EmploymentStatus[] = ["ON_LEAVE", "RESIGNED", "TERMINATED"];

export function employeeView(e: Row) {
  return { id: e.id, employeeNo: e.employeeNo, fullName: e.fullName, position: e.position, department: e.department, contactNumber: e.contactNumber,
    dateHired: day(e.dateHired), status: e.employmentStatus as EmploymentStatus, statusReason: e.statusReason,
    account: e.user ? { id: e.user.id, name: e.user.fullName, login: e.user.username ?? e.user.email } : null,
    createdAt: e.createdAt.toISOString(), updatedAt: e.updatedAt.toISOString() };
}

export async function listEmployees(f: { q?: string; status?: EmploymentStatus; department?: string }) {
  const q = f.q?.trim();
  const rows = await prisma.employee.findMany({
    where: {
      ...(f.status ? { employmentStatus: f.status } : {}), ...(f.department ? { department: f.department } : {}),
      ...(q ? { OR: [{ fullName: { contains: q } }, { employeeNo: { contains: q } }, { position: { contains: q } }] } : {}),
    },
    include: withUser, orderBy: [{ fullName: "asc" }, { id: "asc" }], take: 500,
  });
  const [counts, departments] = await Promise.all([
    prisma.employee.groupBy({ by: ["employmentStatus"], _count: { _all: true } }),
    prisma.employee.findMany({ distinct: ["department"], select: { department: true }, orderBy: { department: "asc" } }),
  ]);
  return {
    employees: rows.map(employeeView),
    counts: Object.fromEntries(counts.map((c) => [c.employmentStatus, c._count._all])) as Partial<Record<EmploymentStatus, number>>,
    departments: departments.map((d) => d.department),
  };
}

export async function getEmployee(id: number) {
  const e = await prisma.employee.findUnique({ where: { id }, include: withUser });
  if (!e) throw notFound();
  const [records, log] = await Promise.all([
    prisma.hrRecord.findMany({ where: { employeeId: id }, include: { createdBy: { select: { fullName: true } } }, orderBy: [{ recordDate: "desc" }, { id: "desc" }] }),
    prisma.auditLog.findMany({ where: { targetType: "Employee", targetId: String(id) }, orderBy: { id: "desc" }, take: 100 }),
  ]);
  const names = new Map((await prisma.user.findMany({ where: { id: { in: log.map((l) => l.actorId).filter((x): x is number => x != null) } }, select: { id: true, fullName: true } })).map((u) => [u.id, u.fullName]));
  return {
    ...employeeView(e),
    records: records.map((r) => ({ id: r.id, recordType: r.recordType, description: r.description, recordDate: day(r.recordDate), createdBy: r.createdBy.fullName, createdAt: r.createdAt.toISOString() })),
    history: log.map((l) => ({ action: l.action, summary: l.summary, actorName: l.actorId ? names.get(l.actorId) ?? null : null, at: l.createdAt.toISOString() })),
  };
}

/** Staff logins not yet linked to an employee (for the optional link on the form). */
export async function linkableUsers(exceptEmployeeId?: number) {
  const users = await prisma.user.findMany({
    where: { role: { name: { in: [...STAFF_ROLES] } }, OR: [{ employee: null }, ...(exceptEmployeeId ? [{ employee: { id: exceptEmployeeId } }] : [])] },
    select: { id: true, fullName: true, username: true, email: true, role: { select: { name: true } } }, orderBy: { fullName: "asc" },
  });
  return { users: users.map((u) => ({ id: u.id, name: u.fullName, login: u.username ?? u.email, role: u.role.name })) };
}

/** A link must point to an existing STAFF login that no other employee uses. */
async function checkLink(tx: Tx, userId: number | null | undefined, employeeId?: number) {
  if (userId == null) return;
  const u = await tx.user.findUnique({ where: { id: userId }, select: { role: { select: { name: true } }, employee: { select: { id: true } } } });
  if (!u || !(STAFF_ROLES as readonly string[]).includes(u.role.name)) throw new HttpError(400, "Please check the highlighted fields.", "validation", { userId: ["Choose a staff account"] });
  if (u.employee && u.employee.id !== employeeId) throw new HttpError(409, "That account is already linked to another employee.", "account_linked", { userId: ["Already linked to another employee"] });
}

export async function createEmployee(actor: Actor, input: z.infer<typeof employeeCreateSchema>) {
  const prior = async () => {
    const p = await prisma.employee.findUnique({ where: { operationKey: input.operationKey }, include: withUser });
    return p ? { employee: employeeView(p), replayed: true } : null;
  };
  const early = await prior();
  if (early) return early;
  const year = phYear();
  await ensureSequence(`employee-${year}`);
  try {
    const e = await withTxRetry(() => prisma.$transaction(async (tx) => {
      await checkLink(tx, input.userId);
      const e = await tx.employee.create({ data: {
        employeeNo: formatNumber("E", year, await nextInSequence(tx, `employee-${year}`)), fullName: input.fullName, position: input.position,
        department: input.department, contactNumber: input.contactNumber, dateHired: new Date(input.dateHired), userId: input.userId ?? null, operationKey: input.operationKey,
      }, include: withUser });
      await audit(tx, null, { actorId: actor.id, action: "employee.created", targetType: "Employee", targetId: e.id, summary: `${e.employeeNo} added (${e.position}, ${e.department})${e.userId ? "; linked to a staff account" : ""}` });
      return e;
    }, STOCK_TX));
    return { employee: employeeView(e), replayed: false };
  } catch (err) {
    if (isUniqueViolation(err)) {
      const p = await prior(); if (p) return p;
      throw new HttpError(409, "That account is already linked to another employee.", "account_linked", { userId: ["Already linked to another employee"] });
    }
    throw err;
  }
}

/** Field edits; the audit row lists changed field NAMES only. Status has its own action. */
export async function updateEmployee(actor: Actor, id: number, input: z.infer<typeof employeeUpdateSchema>) {
  return withTxRetry(() => prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<{ id: number }[]>`SELECT \`id\` FROM \`Employee\` WHERE \`id\` = ${id} FOR UPDATE`;
    if (!rows[0]) throw notFound();
    const before = await tx.employee.findUniqueOrThrow({ where: { id } });
    const next = { fullName: input.fullName, position: input.position, department: input.department, contactNumber: input.contactNumber, dateHired: input.dateHired,
      ...(input.userId !== undefined ? { userId: input.userId } : {}) };
    const old: Record<string, unknown> = { ...before, dateHired: day(before.dateHired) };
    const changed = Object.keys(next).filter((k) => (old[k] ?? null) !== ((next as Record<string, unknown>)[k] ?? null));
    if (!changed.length) return employeeView(await tx.employee.findUniqueOrThrow({ where: { id }, include: withUser }));
    if (changed.includes("userId")) await checkLink(tx, input.userId, id);
    const e = await tx.employee.update({ where: { id }, data: { ...next, dateHired: new Date(input.dateHired) }, include: withUser });
    await audit(tx, null, { actorId: actor.id, action: "employee.updated", targetType: "Employee", targetId: id, summary: `${e.employeeNo}: changed ${changed.map((k) => k === "userId" ? "linked account" : k).join(", ")}` });
    return employeeView(e);
  }));
}

/** Any status to any other; leave, resignation and termination need a reason. BFDC-TBD: whether a Terminated employee may be re-hired on the same record. */
export async function setEmployeeStatus(actor: Actor, id: number, to: EmploymentStatus, reason?: string) {
  const why = reason?.trim() || null;
  if (NEEDS_REASON.includes(to) && !why) throw new HttpError(400, "Please check the highlighted fields.", "validation", { reason: ["Give a reason for the record."] });
  return withTxRetry(() => prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<{ employmentStatus: EmploymentStatus }[]>`SELECT \`employmentStatus\` FROM \`Employee\` WHERE \`id\` = ${id} FOR UPDATE`;
    if (!rows[0]) throw notFound();
    const from = rows[0].employmentStatus;
    if (from === to) return employeeView(await tx.employee.findUniqueOrThrow({ where: { id }, include: withUser }));
    const e = await tx.employee.update({ where: { id }, data: { employmentStatus: to, statusReason: to === "ACTIVE" ? null : why }, include: withUser });
    await audit(tx, null, { actorId: actor.id, action: "employee.status", targetType: "Employee", targetId: id,
      summary: `${e.employeeNo}: ${EMPLOYMENT_STATUS_LABELS[from]} -> ${EMPLOYMENT_STATUS_LABELS[to]}${why ? `; reason: ${why}` : ""}` });
    return employeeView(e);
  }));
}

/** Adds an HR record. There is no edit or delete: corrections are new records. Same operationKey = same record. */
export async function addHrRecord(actor: Actor, employeeId: number, input: z.infer<typeof hrRecordCreateSchema>) {
  const prior = async () => {
    const p = await prisma.hrRecord.findUnique({ where: { operationKey: input.operationKey } });
    if (p && p.employeeId !== employeeId) throw new HttpError(409, "This request was already used. Reload the page and try again.", "operation_key_conflict");
    return p ? { id: p.id, replayed: true } : null;
  };
  const early = await prior();
  if (early) return early;
  if (input.recordDate > phToday()) throw new HttpError(400, "Please check the highlighted fields.", "validation", { recordDate: ["The date cannot be in the future"] });
  try {
    return await withTxRetry(() => prisma.$transaction(async (tx) => {
      const e = await tx.employee.findUnique({ where: { id: employeeId } });
      if (!e) throw notFound();
      const r = await tx.hrRecord.create({ data: { employeeId, recordType: input.recordType, description: input.description, recordDate: new Date(input.recordDate), createdById: actor.id, operationKey: input.operationKey } });
      await audit(tx, null, { actorId: actor.id, action: "employee.record_added", targetType: "Employee", targetId: employeeId, summary: `${e.employeeNo}: ${input.recordType} record dated ${input.recordDate}` });
      return { id: r.id, replayed: false };
    }));
  } catch (err) {
    if (isUniqueViolation(err)) { const p = await prior(); if (p) return p; }
    throw err;
  }
}
