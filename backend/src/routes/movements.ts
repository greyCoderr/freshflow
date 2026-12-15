import { Router } from "express";
import { z } from "zod";
import { MOVEMENT_EFFECT, MOVEMENT_TYPES } from "@freshflow/shared";
import type { Prisma } from "../generated/prisma/index.js";
import { prisma } from "../db.js";

// Mounted behind requirePermission("movement.view") (API_GUARDS). Read-only: movements are never edited or deleted.
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");
const listQuery = z.object({
  from: day.optional(), to: day.optional(),
  productId: z.coerce.number().int().positive().optional(),
  type: z.enum(MOVEMENT_TYPES).optional(),
  reference: z.string().trim().max(40).optional(),
  actorId: z.coerce.number().int().positive().optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});
/** Dates in filters are Philippine calendar days (UTC+8). `to` includes the whole day. */
const manilaStart = (d: string) => new Date(`${d}T00:00:00+08:00`);

export function movementRoutes() {
  const r = Router();
  r.get("/", async (req, res) => {
    const f = listQuery.parse(req.query);
    const where: Prisma.StockMovementWhereInput = {
      ...(f.productId ? { productId: f.productId } : {}),
      ...(f.type ? { type: f.type } : {}),
      ...(f.reference ? { reference: { contains: f.reference } } : {}),
      ...(f.actorId ? { actorId: f.actorId } : {}),
      ...(f.from || f.to ? { createdAt: {
        ...(f.from ? { gte: manilaStart(f.from) } : {}),
        ...(f.to ? { lt: new Date(manilaStart(f.to).getTime() + 86_400_000) } : {}),
      } } : {}),
    };
    const [total, rows] = await Promise.all([
      prisma.stockMovement.count({ where }),
      prisma.stockMovement.findMany({
        where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip: (f.page - 1) * f.pageSize, take: f.pageSize,
        include: { product: { select: { name: true, unit: true } }, actor: { select: { fullName: true, role: { select: { name: true } } } } },
      }),
    ]);
    res.json({
      total, page: f.page, pageSize: f.pageSize,
      rows: rows.map((m) => {
        const e = MOVEMENT_EFFECT[m.type];
        return {
          id: m.id, createdAt: m.createdAt.toISOString(), type: m.type, productId: m.productId, productName: m.product.name, unit: m.product.unit,
          quantity: m.quantity, physicalDelta: e.physical * m.quantity, reservedDelta: e.reserved * m.quantity,
          reference: m.reference, reason: m.reason, actorName: m.actor?.fullName ?? null, actorRole: m.actor?.role.name ?? null,
        };
      }),
    });
  });

  // Choices for the filter bar: every product, and every person who has written a movement.
  r.get("/options", async (_req, res) => {
    const [products, actorIds] = await Promise.all([
      prisma.product.findMany({ select: { id: true, name: true }, orderBy: { name: "asc" } }),
      prisma.stockMovement.findMany({ where: { actorId: { not: null } }, distinct: ["actorId"], select: { actorId: true } }),
    ]);
    const actors = await prisma.user.findMany({ where: { id: { in: actorIds.map((a) => a.actorId!) } }, select: { id: true, fullName: true }, orderBy: { fullName: "asc" } });
    res.json({ products, actors, types: MOVEMENT_TYPES });
  });
  return r;
}
