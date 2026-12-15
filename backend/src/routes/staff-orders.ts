import { Router } from "express";
import { z } from "zod";
import { nextOrderStatuses, ORDER_STATUSES, ORDER_TERMINAL, orderStatusChangeSchema, type OrderStatus, type Permission } from "@freshflow/shared";
import type { Prisma } from "../generated/prisma/index.js";
import { prisma } from "../db.js";
import { HttpError } from "../lib/http.js";
import { deductAt, deliveryEnabled } from "../lib/settings.js";
import { moveOrder } from "../services/orders.js";

// Mounted behind requirePermission("order.manage") (API_GUARDS): SALES, PLANT_STAFF and ADMIN by default.
const idParam = z.object({ id: z.coerce.number().int().positive() });
const listQuery = z.object({
  status: z.enum(ORDER_STATUSES).optional(),
  /** "active" = every non-terminal status */
  view: z.enum(["active", "all"]).optional(),
  q: z.string().trim().max(80).optional(),
});
const notFound = () => new HttpError(404, "We could not find that order.", "not_found");

/** The statuses this user may move the order to right now. The server checks again on submit. */
export function allowedNext(from: OrderStatus, delivery: boolean, perms: readonly Permission[]): OrderStatus[] {
  return nextOrderStatuses(from, delivery).filter((s) => !(s === "CANCELLED" && from !== "NEW" && !perms.includes("order.cancel_late")));
}

const detailInclude = {
  items: { orderBy: { id: "asc" } },
  history: { orderBy: { id: "asc" } },
  customer: { include: { user: { select: { fullName: true, email: true } } } },
} as const satisfies Prisma.OrderInclude;

export function staffOrderRoutes() {
  const r = Router();

  // Work queue: New first (oldest first, so nobody waits longest), then other active, then ended; newest first.
  r.get("/", async (req, res) => {
    const f = listQuery.parse(req.query);
    const where: Prisma.OrderWhereInput = {
      ...(f.status ? { status: f.status } : f.view === "active" ? { status: { notIn: [...ORDER_TERMINAL] } } : {}),
      ...(f.q ? { OR: [
        { orderNo: { contains: f.q.toUpperCase() } },
        { contactName: { contains: f.q } },
        { customer: { user: { fullName: { contains: f.q } } } },
      ] } : {}),
    };
    const rows = await prisma.order.findMany({
      where, take: 300, orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      include: { items: { select: { quantity: true } }, customer: { include: { user: { select: { fullName: true } } } } },
    });
    const rank = (s: OrderStatus) => (s === "NEW" ? 0 : ORDER_TERMINAL.includes(s) ? 2 : 1);
    const out = rows.map((o) => ({
      id: o.id, orderNo: o.orderNo, status: o.status, fulfillment: o.fulfillment,
      customerName: o.customer.user.fullName, contactName: o.contactName, contactNumber: o.contactNumber,
      totalCentavos: o.totalCentavos, itemCount: o.items.reduce((n, i) => n + i.quantity, 0),
      createdAt: o.createdAt.toISOString(), updatedAt: o.updatedAt.toISOString(),
    }));
    out.sort((a, b) => rank(a.status) - rank(b.status) || (a.status === "NEW" && b.status === "NEW" ? a.createdAt.localeCompare(b.createdAt) : 0));
    const counts = await prisma.order.groupBy({ by: ["status"], _count: { _all: true } });
    res.json({ orders: out, counts: Object.fromEntries(counts.map((c) => [c.status, c._count._all])) });
  });

  r.get("/:id", async (req, res) => {
    const p = idParam.safeParse(req.params);
    if (!p.success) throw notFound();
    res.json(await staffOrderView(p.data.id, req.user!.permissions));
  });

  r.post("/:id/status", async (req, res) => {
    const p = idParam.safeParse(req.params);
    if (!p.success) throw notFound();
    const input = orderStatusChangeSchema.parse(req.body);
    const u = req.user!;
    const { replayed } = await moveOrder({ id: u.id, role: u.role, permissions: u.permissions }, { kind: "staff" },
      { where: { id: p.data.id }, to: input.to, reason: input.reason, operationKey: input.operationKey });
    res.json({ ...(await staffOrderView(p.data.id, u.permissions)), replayed });
  });
  return r;
}

async function staffOrderView(id: number, perms: readonly Permission[]) {
  const o = await prisma.order.findUnique({ where: { id }, include: detailInclude });
  if (!o) throw notFound();
  const actorIds = [...new Set(o.history.map((h) => h.actorId).filter((x): x is number => x != null))];
  const actors = new Map((await prisma.user.findMany({ where: { id: { in: actorIds } }, select: { id: true, fullName: true } })).map((a) => [a.id, a.fullName]));
  const [delivery, deduct] = await Promise.all([deliveryEnabled(), deductAt()]);
  return {
    id: o.id, orderNo: o.orderNo, status: o.status, fulfillment: o.fulfillment, deducted: o.deducted, deductAt: deduct,
    customer: { name: o.customer.user.fullName, email: o.customer.user.email },
    contactName: o.contactName, contactNumber: o.contactNumber, address: o.address, note: o.note, staffNote: o.staffNote,
    totalCentavos: o.totalCentavos, createdAt: o.createdAt.toISOString(), updatedAt: o.updatedAt.toISOString(),
    items: o.items.map((i) => ({ productId: i.productId, productName: i.productName, unit: i.unit, unitPriceCentavos: i.unitPriceCentavos, quantity: i.quantity, subtotalCentavos: i.subtotalCentavos })),
    history: o.history.map((h) => ({ fromStatus: h.fromStatus, toStatus: h.toStatus, reason: h.reason, actorRole: h.actorRole, actorName: h.actorId ? actors.get(h.actorId) ?? null : null, at: h.createdAt.toISOString() })),
    allowedNext: allowedNext(o.status, delivery, perms),
  };
}
