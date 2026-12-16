import { availableStock, stockLevel, type MovementType, type OrderStatus } from "@freshflow/shared";
import { prisma } from "../db.js";
import { phDateOf, phRange, phTodayStr } from "../lib/phdate.js";

// 0012: dashboard and reports from stored rows only (no estimates, no invented metrics).
// "Sales" = POS sales (recorded when paid) + online orders that reached COMPLETED (counted on the day they were completed).
// BFDC-TBD: whether BFDC counts online sales on completion (as here) or on confirmation.

const ACTIVE: OrderStatus[] = ["NEW", "CONFIRMED", "PREPARING", "READY_FOR_PICKUP", "OUT_FOR_DELIVERY"];

async function completedOrdersIn(range: { gte: Date; lt: Date }) {
  const done = await prisma.orderStatusHistory.findMany({
    where: { toStatus: "COMPLETED", createdAt: range },
    select: { createdAt: true, order: { select: { id: true, orderNo: true, totalCentavos: true, fulfillment: true } } },
    orderBy: { createdAt: "asc" },
  });
  // One COMPLETED entry per order (COMPLETED is terminal); keep the first defensively.
  const seen = new Set<number>();
  return done.filter((d) => !seen.has(d.order.id) && seen.add(d.order.id));
}

export async function dashboard(opts: { canSeeOrders: boolean }) {
  const today = phTodayStr();
  const range = phRange(today, today);
  const [pos, online, byStatus, oldestNew, balances, openConcerns, recent] = await Promise.all([
    prisma.sale.aggregate({ where: { createdAt: range }, _count: { _all: true }, _sum: { totalCentavos: true } }),
    completedOrdersIn(range),
    prisma.order.groupBy({ by: ["status"], where: { status: { in: ACTIVE } }, _count: { _all: true } }),
    prisma.order.findFirst({ where: { status: "NEW" }, orderBy: { createdAt: "asc" }, select: { createdAt: true } }),
    prisma.inventoryBalance.findMany({ where: { product: { isActive: true } }, include: { product: { select: { id: true, name: true, unit: true } } } }),
    prisma.feedbackConcern.count({ where: { status: { in: ["OPEN", "IN_REVIEW"] } } }),
    opts.canSeeOrders
      ? prisma.order.findMany({ orderBy: { createdAt: "desc" }, take: 8, select: { orderNo: true, status: true, totalCentavos: true, fulfillment: true, createdAt: true } })
      : Promise.resolve(null),
  ]);
  const counts = Object.fromEntries(ACTIVE.map((s) => [s, byStatus.find((b) => b.status === s)?._count._all ?? 0])) as Record<OrderStatus, number>;
  const low = balances
    .map((b) => { const available = availableStock(b.physicalStock, b.reservedStock); return { productId: b.product.id, name: b.product.name, unit: b.product.unit, available, reorderLevel: b.reorderLevel, level: stockLevel(available, b.reorderLevel) }; })
    .filter((b) => b.level !== "OK")
    .sort((a, b) => a.available - b.available || a.name.localeCompare(b.name));
  return {
    date: today,
    sales: {
      pos: { count: pos._count._all, totalCentavos: pos._sum.totalCentavos ?? 0 },
      online: { count: online.length, totalCentavos: online.reduce((s, o) => s + o.order.totalCentavos, 0) },
    },
    activeOrders: counts,
    waiting: { count: counts.NEW, oldestAt: oldestNew?.createdAt.toISOString() ?? null },
    lowStock: { count: low.length, items: low.slice(0, 10) },
    openConcerns,
    recentOrders: recent?.map((o) => ({ ...o, createdAt: o.createdAt.toISOString() })) ?? null,
  };
}

export async function ordersReport(f: { from: string; to: string; status?: OrderStatus }, opts: { withNames: boolean }) {
  const rows = await prisma.order.findMany({
    where: { createdAt: phRange(f.from, f.to), ...(f.status ? { status: f.status } : {}) },
    select: { orderNo: true, createdAt: true, status: true, fulfillment: true, totalCentavos: true, contactName: true, _count: { select: { items: true } } },
    orderBy: { createdAt: "asc" }, take: 5000,
  });
  const byStatus: Partial<Record<OrderStatus, { count: number; totalCentavos: number }>> = {};
  for (const r of rows) { const b = (byStatus[r.status] ??= { count: 0, totalCentavos: 0 }); b.count++; b.totalCentavos += r.totalCentavos; }
  return {
    ...f,
    orders: rows.map((r) => ({ orderNo: r.orderNo, createdAt: r.createdAt.toISOString(), status: r.status, fulfillment: r.fulfillment, items: r._count.items,
      totalCentavos: r.totalCentavos, ...(opts.withNames ? { customer: r.contactName } : {}) })),
    byStatus, truncated: rows.length === 5000,
  };
}

export async function salesReport(f: { from: string; to: string }) {
  const range = phRange(f.from, f.to);
  const [pos, online] = await Promise.all([
    prisma.sale.findMany({ where: { createdAt: range }, select: { reference: true, createdAt: true, totalCentavos: true, paymentMethod: true }, orderBy: { createdAt: "asc" }, take: 10000 }),
    completedOrdersIn(range),
  ]);
  const lines = [
    ...pos.map((s) => ({ at: s.createdAt, source: "POS" as const, reference: s.reference, totalCentavos: s.totalCentavos, payment: s.paymentMethod })),
    ...online.map((o) => ({ at: o.createdAt, source: "ONLINE" as const, reference: o.order.orderNo, totalCentavos: o.order.totalCentavos, payment: "Pay at pickup" })),
  ].sort((a, b) => a.at.getTime() - b.at.getTime());
  const days = new Map<string, { date: string; posCount: number; posCentavos: number; onlineCount: number; onlineCentavos: number }>();
  for (const l of lines) {
    const d = phDateOf(l.at);
    const day = days.get(d) ?? { date: d, posCount: 0, posCentavos: 0, onlineCount: 0, onlineCentavos: 0 };
    if (l.source === "POS") { day.posCount++; day.posCentavos += l.totalCentavos; } else { day.onlineCount++; day.onlineCentavos += l.totalCentavos; }
    days.set(d, day);
  }
  const sum = (k: "posCentavos" | "onlineCentavos" | "posCount" | "onlineCount") => [...days.values()].reduce((s, d) => s + d[k], 0);
  return {
    ...f,
    days: [...days.values()],
    totals: { posCount: sum("posCount"), posCentavos: sum("posCentavos"), onlineCount: sum("onlineCount"), onlineCentavos: sum("onlineCentavos"), allCentavos: sum("posCentavos") + sum("onlineCentavos") },
    lines: lines.map((l) => ({ ...l, at: l.at.toISOString() })),
  };
}

export async function stockReport(f: { from: string; to: string }) {
  const [products, moves] = await Promise.all([
    prisma.product.findMany({ include: { balance: true }, orderBy: [{ isActive: "desc" }, { name: "asc" }] }),
    prisma.stockMovement.groupBy({ by: ["productId", "type"], where: { createdAt: phRange(f.from, f.to) }, _sum: { quantity: true } }),
  ]);
  return {
    ...f,
    products: products.map((p) => {
      const physical = p.balance?.physicalStock ?? 0, reserved = p.balance?.reservedStock ?? 0, reorderLevel = p.balance?.reorderLevel ?? 0;
      const available = availableStock(physical, reserved);
      const m = Object.fromEntries(moves.filter((x) => x.productId === p.id).map((x) => [x.type, x._sum.quantity ?? 0])) as Partial<Record<MovementType, number>>;
      return { id: p.id, name: p.name, unit: p.unit, isActive: p.isActive, physical, reserved, available, reorderLevel, level: stockLevel(available, reorderLevel),
        in: (m.STOCK_IN ?? 0) + (m.ADJUSTMENT_IN ?? 0), soldPos: m.POS_SALE_OUT ?? 0, soldOnline: m.ORDER_OUT ?? 0, adjustedOut: m.ADJUSTMENT_OUT ?? 0 };
    }),
  };
}

/* ---------- CSV (RFC 4180; cells that start like a formula are prefixed with ' so spreadsheets do not run them) ---------- */
const cell = (v: unknown) => {
  let s = v == null ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
export const toCsv = (head: string[], rows: unknown[][]) => "﻿" + [head, ...rows].map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n";
export const pesos = (c: number) => (c / 100).toFixed(2);
