import { MEMBER_STATUS_LABELS, type MemberStatus, type memberApplySchema, type memberCreateSchema, type memberUpdateSchema } from "@freshflow/shared";
import type { z } from "zod";
import { Prisma } from "../generated/prisma/index.js";
import { prisma } from "../db.js";
import { HttpError } from "../lib/http.js";
import { audit } from "../lib/audit.js";
import { ensureSequence, formatNumber, nextInSequence, phToday, phYear } from "../lib/sequence.js";
import { isUniqueViolation, STOCK_TX, withTxRetry } from "../lib/tx.js";

// 0009: membership profiling (docs/09). Personal data: member.view to read, member.manage to change (RA 10173).
// Members are never deleted; Inactive instead. Every change is audited with the changed FIELD NAMES only.
type Tx = Prisma.TransactionClient;
type Row = Prisma.MemberGetPayload<object>;
export interface Actor { id: number }

const notFound = () => new HttpError(404, "We could not find that member.", "not_found");
const keyConflict = () => new HttpError(409, "This request was already used. Reload the page and try again.", "operation_key_conflict");
const day = (d: Date) => d.toISOString().slice(0, 10);

export function memberView(m: Row) {
  return { id: m.id, memberNo: m.memberNo, fullName: m.fullName, address: m.address, contactNumber: m.contactNumber, membershipType: m.membershipType,
    membershipDate: day(m.membershipDate), status: m.status as MemberStatus, statusReason: m.statusReason, hasAccount: m.userId != null,
    createdAt: m.createdAt.toISOString(), updatedAt: m.updatedAt.toISOString() };
}

/** Allocates the next member number for this year inside the transaction (collision-safe, see NumberSequence). */
async function newMemberNo(tx: Tx, year: number) { return formatNumber("M", year, await nextInSequence(tx, `member-${year}`)); }

export async function listMembers(f: { q?: string; status?: MemberStatus; type?: string }) {
  const q = f.q?.trim();
  const rows = await prisma.member.findMany({
    where: {
      ...(f.status ? { status: f.status } : {}), ...(f.type ? { membershipType: f.type } : {}),
      ...(q ? { OR: [{ fullName: { contains: q } }, { memberNo: { contains: q } }, { contactNumber: { contains: q } }] } : {}),
    },
    orderBy: [{ fullName: "asc" }, { id: "asc" }], take: 500,
  });
  const counts = await prisma.member.groupBy({ by: ["status"], _count: { _all: true } });
  return { members: rows.map(memberView), counts: Object.fromEntries(counts.map((c) => [c.status, c._count._all])) as Partial<Record<MemberStatus, number>> };
}

export async function getMember(id: number) {
  const m = await prisma.member.findUnique({ where: { id } });
  if (!m) throw notFound();
  // History = the audit trail for this member (who did what, which fields), newest first.
  const log = await prisma.auditLog.findMany({ where: { targetType: "Member", targetId: String(id) }, orderBy: { id: "desc" }, take: 100 });
  const names = new Map((await prisma.user.findMany({ where: { id: { in: log.map((l) => l.actorId).filter((x): x is number => x != null) } }, select: { id: true, fullName: true } })).map((u) => [u.id, u.fullName]));
  return { ...memberView(m), history: log.map((l) => ({ action: l.action, summary: l.summary, actorName: l.actorId ? names.get(l.actorId) ?? null : null, at: l.createdAt.toISOString() })) };
}

/** Possible duplicates: same full name AND same contact number (docs/09: warn, do not block). */
async function duplicates(fullName: string, contactNumber: string | null, exceptId?: number) {
  if (!contactNumber) return [];
  const rows = await prisma.member.findMany({ where: { fullName, contactNumber, ...(exceptId ? { NOT: { id: exceptId } } : {}) }, take: 5 });
  return rows.map((m) => ({ id: m.id, memberNo: m.memberNo, fullName: m.fullName, status: m.status }));
}

/** Walk-in registration by Membership/HR: Active at once. */
export async function registerMember(actor: Actor, input: z.infer<typeof memberCreateSchema>) {
  const prior = async () => {
    const p = await prisma.member.findUnique({ where: { operationKey: input.operationKey } });
    return p ? { member: memberView(p), replayed: true } : null;
  };
  const early = await prior();
  if (early) return early;
  if (!input.confirmDuplicate) {
    const dup = await duplicates(input.fullName, input.contactNumber);
    if (dup.length) throw new HttpError(409, "A member with the same name and contact number already exists. Check the list, then confirm if this is a different person.", "possible_duplicate", undefined, { duplicates: dup });
  }
  const year = phYear();
  await ensureSequence(`member-${year}`);
  try {
    const m = await withTxRetry(() => prisma.$transaction(async (tx) => {
      const m = await tx.member.create({ data: {
        memberNo: await newMemberNo(tx, year), fullName: input.fullName, address: input.address, contactNumber: input.contactNumber,
        membershipType: input.membershipType, membershipDate: new Date(input.membershipDate ?? phToday()), status: "ACTIVE", operationKey: input.operationKey,
      } });
      await audit(tx, null, { actorId: actor.id, action: "member.registered", targetType: "Member", targetId: m.id, summary: `${m.memberNo} registered (walk-in, ${m.membershipType})${input.confirmDuplicate ? "; possible duplicate confirmed" : ""}` });
      return m;
    }, STOCK_TX));
    return { member: memberView(m), replayed: false };
  } catch (e) {
    if (isUniqueViolation(e)) { const p = await prior(); if (p) return p; }
    throw e;
  }
}

/** Edits: fields only (status has its own actions). The audit row names the changed fields, not their values. */
export async function updateMember(actor: Actor, id: number, input: z.infer<typeof memberUpdateSchema>) {
  return withTxRetry(() => prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<{ id: number }[]>`SELECT \`id\` FROM \`Member\` WHERE \`id\` = ${id} FOR UPDATE`;
    if (!rows[0]) throw notFound();
    const before = await tx.member.findUniqueOrThrow({ where: { id } });
    const next = { fullName: input.fullName, address: input.address, contactNumber: input.contactNumber, membershipType: input.membershipType, membershipDate: input.membershipDate };
    const changed = (Object.keys(next) as (keyof typeof next)[]).filter((k) => (k === "membershipDate" ? day(before.membershipDate) : before[k] ?? null) !== (next[k] ?? null));
    if (!changed.length) return memberView(before);
    const m = await tx.member.update({ where: { id }, data: { ...next, membershipDate: new Date(input.membershipDate) } });
    await audit(tx, null, { actorId: actor.id, action: "member.updated", targetType: "Member", targetId: id, summary: `${m.memberNo}: changed ${changed.join(", ")}` });
    return memberView(m);
  }));
}

/** Approve (Pending -> Active), deactivate (any -> Inactive, reason required) or reactivate (Inactive -> Active). */
export async function setMemberStatus(actor: Actor, id: number, to: "ACTIVE" | "INACTIVE", reason?: string) {
  const why = reason?.trim() || null;
  if (to === "INACTIVE" && !why) throw new HttpError(400, "Please check the highlighted fields.", "validation", { reason: ["Give a reason. An applicant sees it."] });
  return withTxRetry(() => prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<{ status: MemberStatus }[]>`SELECT \`status\` FROM \`Member\` WHERE \`id\` = ${id} FOR UPDATE`;
    if (!rows[0]) throw notFound();
    const from = rows[0].status;
    if (from === to) return memberView(await tx.member.findUniqueOrThrow({ where: { id } })); // a repeated click changes nothing
    const m = await tx.member.update({ where: { id }, data: { status: to, statusReason: to === "INACTIVE" ? why : null } });
    if (m.userId) {
      await tx.notification.create({ data: { userId: m.userId, title: `Membership ${MEMBER_STATUS_LABELS[to]}`,
        body: (to === "ACTIVE" ? `Your BFDC membership is active. Member number ${m.memberNo}.` : `Your membership is inactive. Reason: ${why}`).slice(0, 300), link: "/account" } });
    }
    await audit(tx, null, { actorId: actor.id, action: from === "PENDING" && to === "ACTIVE" ? "member.approved" : to === "ACTIVE" ? "member.reactivated" : "member.deactivated",
      targetType: "Member", targetId: id, summary: `${m.memberNo}: ${from} -> ${to}${why ? `; reason: ${why}` : ""}` });
    return memberView(m);
  }));
}

/* ---------- customer self-service (/api/membership) ---------- */

export async function myMembership(userId: number) {
  const m = await prisma.member.findUnique({ where: { userId } });
  return { application: m ? memberView(m) : null };
}

/** A customer applies once; an Inactive applicant may apply again (BFDC-TBD), which puts the same record back to Pending. */
export async function applyForMembership(userId: number, input: z.infer<typeof memberApplySchema>) {
  if (!(await prisma.customer.findUnique({ where: { userId } }))) throw new HttpError(403, "Only customer accounts can apply for membership.", "forbidden");
  const year = phYear();
  await ensureSequence(`member-${year}`);
  try {
    return await withTxRetry(() => prisma.$transaction(async (tx) => {
      const byKey = await tx.member.findUnique({ where: { operationKey: input.operationKey } });
      if (byKey) { if (byKey.userId !== userId) throw keyConflict(); return { application: memberView(byKey), replayed: true }; }
      const mine = await tx.member.findUnique({ where: { userId } });
      if (mine && mine.status !== "INACTIVE") throw new HttpError(409, mine.status === "PENDING" ? "Your application is already waiting for review." : "You are already a member.", "already_applied", undefined, { application: memberView(mine) });
      const data = { fullName: input.fullName, address: input.address, contactNumber: input.contactNumber, membershipType: input.membershipType, membershipDate: new Date(phToday()), status: "PENDING" as const, statusReason: null, operationKey: input.operationKey };
      const m = mine
        ? await tx.member.update({ where: { id: mine.id }, data })
        : await tx.member.create({ data: { ...data, userId, memberNo: await newMemberNo(tx, year) } });
      await audit(tx, null, { actorId: userId, action: mine ? "member.reapplied" : "member.applied", targetType: "Member", targetId: m.id, summary: `${m.memberNo}: application (${m.membershipType})` });
      return { application: memberView(m), replayed: false };
    }, STOCK_TX));
  } catch (e) {
    if (!isUniqueViolation(e)) throw e;
    const again = await prisma.member.findUnique({ where: { operationKey: input.operationKey } });
    if (again?.userId === userId) return { application: memberView(again), replayed: true };
    const mine = await prisma.member.findUnique({ where: { userId } }); // two first applications at once (userId unique)
    if (mine) return { application: memberView(mine), replayed: true };
    throw e;
  }
}
