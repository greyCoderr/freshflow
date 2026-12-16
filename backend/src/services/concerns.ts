import {
  CONCERN_KIND_LABELS, CONCERN_STATUS_LABELS, canMoveConcern, nextConcernStatuses,
  type ConcernCreateInput, type ConcernStatus, type RoleName,
} from "@freshflow/shared";
import type { Prisma } from "../generated/prisma/index.js";
import { prisma } from "../db.js";
import { HttpError } from "../lib/http.js";
import { audit } from "../lib/audit.js";
import { isUniqueViolation, withTxRetry } from "../lib/tx.js";

// 0008: feedback and concerns (a small part of Order Management, docs/08).
// Customers reach only their own concerns (another customer's answers the same 404 as a missing one).
// Responses and status history are append-only: there is no edit or delete anywhere.
type Tx = Prisma.TransactionClient;
export interface Actor { id: number; role: RoleName }

export const concernRef = (id: number) => `C-${String(id).padStart(5, "0")}`;
const notFound = () => new HttpError(404, "We could not find that concern.", "not_found");
const keyConflict = () => new HttpError(409, "This request was already used. Reload the page and try again.", "operation_key_conflict");
const closed = () => new HttpError(409, "This concern is resolved, so it can no longer take replies. Send a new one if you need more help.", "concern_closed");

async function customerOf(userId: number) {
  const c = await prisma.customer.findUnique({ where: { userId } });
  if (!c) throw new HttpError(403, "Only customer accounts can send feedback or concerns.", "forbidden");
  return c;
}

/** Locks the concern row (two staff answering at once, or a customer replying while staff resolve, run in turn). */
async function lockConcern(tx: Tx, id: number) {
  const rows = await tx.$queryRaw<{ id: number; status: ConcernStatus; customerId: number }[]>`
    SELECT \`id\`, \`status\`, \`customerId\` FROM \`FeedbackConcern\` WHERE \`id\` = ${id} FOR UPDATE`;
  return rows[0] ? { id: Number(rows[0].id), status: rows[0].status, customerId: Number(rows[0].customerId) } : null;
}

const include = {
  order: { select: { orderNo: true, status: true, totalCentavos: true } },
  responses: { orderBy: [{ createdAt: "asc" }, { id: "asc" }] },
  history: { orderBy: [{ createdAt: "asc" }, { id: "asc" }] },
} satisfies Prisma.FeedbackConcernInclude;
type Full = Prisma.FeedbackConcernGetPayload<{ include: typeof include }>;

/** The customer's view: staff are shown as "BFDC staff", never by name. */
function customerView(c: Full) {
  return {
    id: c.id, ref: concernRef(c.id), kind: c.kind, kindLabel: CONCERN_KIND_LABELS[c.kind], subject: c.subject, message: c.message,
    status: c.status, orderNo: c.order?.orderNo ?? null, createdAt: c.createdAt.toISOString(), updatedAt: c.updatedAt.toISOString(),
    canReply: c.status !== "RESOLVED", // BFDC-TBD (08 #7): replies only while not resolved; no reopening
    thread: c.responses.map((r) => ({ id: r.id, fromCustomer: r.authorRole === "CUSTOMER", author: r.authorRole === "CUSTOMER" ? "You" : "BFDC staff", message: r.message, at: r.createdAt.toISOString() })),
  };
}

/* ---------- customer ---------- */

export async function createConcern(userId: number, input: ConcernCreateInput) {
  const customer = await customerOf(userId);
  const prior = async () => {
    const p = await prisma.feedbackConcern.findUnique({ where: { operationKey: input.operationKey }, include });
    if (!p) return null;
    if (p.customerId !== customer.id) throw keyConflict();
    return { concern: customerView(p), replayed: true };
  };
  const early = await prior();
  if (early) return early;

  let orderId: number | null = null;
  if (input.orderNo) {
    const o = await prisma.order.findFirst({ where: { orderNo: input.orderNo, customerId: customer.id }, select: { id: true } });
    if (!o) throw new HttpError(400, "Please check the highlighted fields.", "validation", { orderNo: ["Choose one of your own orders"] });
    orderId = o.id;
  }
  try {
    const c = await prisma.$transaction(async (tx) => {
      const c = await tx.feedbackConcern.create({
        data: { customerId: customer.id, orderId, kind: input.kind, subject: input.subject, message: input.message, operationKey: input.operationKey,
          history: { create: { fromStatus: null, toStatus: "OPEN", actorId: userId, actorRole: "CUSTOMER" } } },
        include,
      });
      return c;
    });
    return { concern: customerView(c), replayed: false };
  } catch (e) {
    if (!isUniqueViolation(e)) throw e;
    const p = await prior(); // the same submit raced itself (double click): return the first one
    if (p) return p;
    throw e;
  }
}

export async function listOwnConcerns(userId: number) {
  const customer = await prisma.customer.findUnique({ where: { userId } });
  if (!customer) return []; // staff accounts with concern.submit (ADMIN) simply have none of their own
  const rows = await prisma.feedbackConcern.findMany({ where: { customerId: customer.id }, include, orderBy: [{ updatedAt: "desc" }, { id: "desc" }], take: 200 });
  return rows.map((c) => { const v = customerView(c); return { id: v.id, ref: v.ref, kind: v.kind, kindLabel: v.kindLabel, subject: v.subject, status: v.status, orderNo: v.orderNo, createdAt: v.createdAt, updatedAt: v.updatedAt, replies: v.thread.filter((t) => !t.fromCustomer).length }; });
}

export async function getOwnConcern(userId: number, id: number) {
  const customer = await customerOf(userId);
  const c = await prisma.feedbackConcern.findFirst({ where: { id, customerId: customer.id }, include });
  if (!c) throw notFound();
  return customerView(c);
}

/** BFDC-TBD (08 #7): a clarification while the concern is not resolved. A reply to a Responded concern puts it back In Review. */
export async function replyOwnConcern(userId: number, id: number, input: { operationKey: string; message: string }) {
  const customer = await customerOf(userId);
  try {
    await withTxRetry(() => prisma.$transaction(async (tx) => {
      const c = await lockConcern(tx, id);
      if (!c || c.customerId !== customer.id) throw notFound();
      const p = await tx.concernResponse.findUnique({ where: { operationKey: input.operationKey } });
      if (p) { if (p.concernId !== id) throw keyConflict(); return; }
      if (c.status === "RESOLVED") throw closed();
      await tx.concernResponse.create({ data: { concernId: id, authorId: userId, authorRole: "CUSTOMER", message: input.message, operationKey: input.operationKey } });
      if (c.status === "RESPONDED") {
        await tx.concernStatusHistory.create({ data: { concernId: id, fromStatus: "RESPONDED", toStatus: "IN_REVIEW", note: "Customer replied", actorId: userId, actorRole: "CUSTOMER" } });
        await tx.feedbackConcern.update({ where: { id }, data: { status: "IN_REVIEW" } });
      } else {
        await tx.feedbackConcern.update({ where: { id }, data: { updatedAt: new Date() } });
      }
    }));
  } catch (e) {
    if (!isUniqueViolation(e)) throw e; // same key twice at once: the first one won
  }
  return getOwnConcern(userId, id);
}

/* ---------- staff (concern.respond) ---------- */

const STATUS_ORDER: Record<ConcernStatus, number> = { OPEN: 0, IN_REVIEW: 1, RESPONDED: 2, RESOLVED: 3 };

/** Open first (oldest first, they have waited longest), then In Review, Responded, Resolved (newest first). */
export async function staffListConcerns(f: { status?: ConcernStatus; q?: string; view?: "active" | "all" }) {
  const q = f.q?.trim();
  const ref = q && /^c-?\d+$/i.test(q) ? Number(q.replace(/\D/g, "")) : null;
  const where: Prisma.FeedbackConcernWhereInput = {
    ...(f.status ? { status: f.status } : f.view === "all" ? {} : { status: { not: "RESOLVED" } }),
    ...(q ? { OR: [{ subject: { contains: q } }, { customer: { user: { fullName: { contains: q } } } }, { order: { orderNo: q } }, ...(ref ? [{ id: ref }] : [])] } : {}),
  };
  const [rows, grouped] = await Promise.all([
    prisma.feedbackConcern.findMany({ where, take: 300, include: { customer: { include: { user: { select: { fullName: true } } } }, order: { select: { orderNo: true } }, _count: { select: { responses: true } } } }),
    prisma.feedbackConcern.groupBy({ by: ["status"], _count: { _all: true } }),
  ]);
  rows.sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status]
    || (a.status === "OPEN" ? a.createdAt.getTime() - b.createdAt.getTime() : b.updatedAt.getTime() - a.updatedAt.getTime()));
  return {
    concerns: rows.map((c) => ({ id: c.id, ref: concernRef(c.id), kind: c.kind, subject: c.subject, status: c.status, customerName: c.customer.user.fullName,
      orderNo: c.order?.orderNo ?? null, responses: c._count.responses, createdAt: c.createdAt.toISOString(), updatedAt: c.updatedAt.toISOString() })),
    counts: Object.fromEntries(grouped.map((g) => [g.status, g._count._all])) as Partial<Record<ConcernStatus, number>>,
  };
}

export async function staffConcernDetail(id: number) {
  const c = await prisma.feedbackConcern.findUnique({ where: { id }, include: { ...include, customer: { include: { user: { select: { fullName: true, email: true } } } } } });
  if (!c) throw notFound();
  const ids = [...new Set([...c.responses.map((r) => r.authorId), ...c.history.map((h) => h.actorId).filter((x): x is number => x != null)])];
  const names = new Map((await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, fullName: true } })).map((u) => [u.id, u.fullName]));
  return {
    id: c.id, ref: concernRef(c.id), kind: c.kind, subject: c.subject, message: c.message, status: c.status,
    customer: { name: c.customer.user.fullName, email: c.customer.user.email, contactNumber: c.customer.contactNumber },
    order: c.order ? { orderNo: c.order.orderNo, status: c.order.status, totalCentavos: c.order.totalCentavos } : null,
    createdAt: c.createdAt.toISOString(),
    thread: c.responses.map((r) => ({ id: r.id, fromCustomer: r.authorRole === "CUSTOMER", author: names.get(r.authorId) ?? "—", authorRole: r.authorRole, message: r.message, at: r.createdAt.toISOString() })),
    history: c.history.map((h) => ({ fromStatus: h.fromStatus, toStatus: h.toStatus, note: h.note, actorName: h.actorId ? names.get(h.actorId) ?? null : null, actorRole: h.actorRole, at: h.createdAt.toISOString() })),
    // Responded is reached by sending a response, so it is not offered as a plain button.
    allowedNext: nextConcernStatuses(c.status).filter((s) => s !== "RESPONDED"),
    canRespond: c.status !== "RESOLVED",
  };
}

function notice(userId: number, id: number, title: string, body: string) {
  return { userId, title: `${concernRef(id)}: ${title}`.slice(0, 120), body: body.slice(0, 300), link: `/concerns/${id}` };
}

/** A response (required before Responded). From Open it passes In Review on the way, both steps recorded. */
export async function respondToConcern(actor: Actor, id: number, input: { operationKey: string; message: string }) {
  try {
    await withTxRetry(() => prisma.$transaction(async (tx) => {
      const c = await lockConcern(tx, id);
      if (!c) throw notFound();
      const p = await tx.concernResponse.findUnique({ where: { operationKey: input.operationKey } });
      if (p) { if (p.concernId !== id) throw keyConflict(); return; }
      if (c.status === "RESOLVED") throw closed();
      await tx.concernResponse.create({ data: { concernId: id, authorId: actor.id, authorRole: actor.role, message: input.message, operationKey: input.operationKey } });
      const steps: [ConcernStatus, ConcernStatus][] = c.status === "OPEN" ? [["OPEN", "IN_REVIEW"], ["IN_REVIEW", "RESPONDED"]] : c.status === "IN_REVIEW" ? [["IN_REVIEW", "RESPONDED"]] : [];
      for (const [from, to] of steps) {
        await tx.concernStatusHistory.create({ data: { concernId: id, fromStatus: from, toStatus: to, note: to === "RESPONDED" ? "Response sent" : null, actorId: actor.id, actorRole: actor.role } });
      }
      await tx.feedbackConcern.update({ where: { id }, data: { status: steps.length ? "RESPONDED" : c.status, updatedAt: new Date() } });
      const owner = await tx.customer.findUniqueOrThrow({ where: { id: c.customerId }, select: { userId: true } });
      await tx.notification.create({ data: notice(owner.userId, id, "BFDC replied", input.message) });
      await audit(tx, null, { actorId: actor.id, action: "concern.responded", targetType: "FeedbackConcern", targetId: id,
        summary: `${concernRef(id)}: response sent${steps.length ? `; ${c.status} -> RESPONDED` : ""}` });
    }));
  } catch (e) {
    if (!isUniqueViolation(e)) throw e;
  }
  return staffConcernDetail(id);
}

/** In Review or Resolved, along the shared state machine. Every change is recorded and audited. */
export async function setConcernStatus(actor: Actor, id: number, input: { operationKey: string; to: "IN_REVIEW" | "RESOLVED"; note?: string }) {
  try {
    await withTxRetry(() => prisma.$transaction(async (tx) => {
      const c = await lockConcern(tx, id);
      if (!c) throw notFound();
      const p = await tx.concernStatusHistory.findUnique({ where: { operationKey: input.operationKey } });
      if (p) { if (p.concernId !== id) throw keyConflict(); return; }
      if (!canMoveConcern(c.status, input.to)) {
        throw new HttpError(409, `A concern that is ${CONCERN_STATUS_LABELS[c.status]} cannot be moved to ${CONCERN_STATUS_LABELS[input.to]}. Reload to see its current status.`, "invalid_transition", undefined, { status: c.status });
      }
      const note = input.note?.trim() || null;
      await tx.concernStatusHistory.create({ data: { concernId: id, fromStatus: c.status, toStatus: input.to, note, actorId: actor.id, actorRole: actor.role, operationKey: input.operationKey } });
      await tx.feedbackConcern.update({ where: { id }, data: { status: input.to } });
      if (input.to === "RESOLVED") {
        const owner = await tx.customer.findUniqueOrThrow({ where: { id: c.customerId }, select: { userId: true } });
        await tx.notification.create({ data: notice(owner.userId, id, "Resolved", note ?? "BFDC marked your concern as resolved.") });
      }
      await audit(tx, null, { actorId: actor.id, action: "concern.status_changed", targetType: "FeedbackConcern", targetId: id,
        summary: `${concernRef(id)}: ${c.status} -> ${input.to}${note ? `; note: ${note}` : ""}` });
    }));
  } catch (e) {
    if (!isUniqueViolation(e)) throw e;
  }
  return staffConcernDetail(id);
}
