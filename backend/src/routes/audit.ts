import { Router } from "express";
import { auditQuerySchema } from "@freshflow/shared";
import { prisma } from "../db.js";

// Mounted behind requirePermission("audit.view") (API_GUARDS /api/audit). Read-only: the log has no write route.
// Summaries are written to be safe (field names, codes, reasons); passwords and tokens are never logged.
const PAGE = 50;
/** Philippine calendar day -> UTC instant range (Asia/Manila is UTC+8, no DST). */
const phStart = (d: string) => new Date(`${d}T00:00:00+08:00`);
const phEndExclusive = (d: string) => new Date(phStart(d).getTime() + 86_400_000);

export function auditRoutes() {
  const r = Router();
  r.get("/", async (req, res) => {
    const f = auditQuerySchema.parse(req.query);
    const where = {
      ...(f.actorId ? { actorId: f.actorId } : {}),
      ...(f.action ? { action: { startsWith: f.action } } : {}),
      ...(f.targetType ? { targetType: f.targetType } : {}),
      ...(f.targetId ? { targetId: f.targetId } : {}),
      ...(f.from || f.to ? { createdAt: { ...(f.from ? { gte: phStart(f.from) } : {}), ...(f.to ? { lt: phEndExclusive(f.to) } : {}) } } : {}),
      ...(f.before ? { id: { lt: f.before } } : {}),
    };
    const rows = await prisma.auditLog.findMany({ where, orderBy: { id: "desc" }, take: PAGE + 1, include: { actor: { select: { fullName: true } } } });
    const page = rows.slice(0, PAGE);
    res.json({
      entries: page.map((l) => ({ id: l.id, at: l.createdAt.toISOString(), actorId: l.actorId, actorName: l.actor?.fullName ?? (l.actorId ? null : "System"),
        action: l.action, targetType: l.targetType, targetId: l.targetId, summary: l.summary })),
      nextBefore: rows.length > PAGE ? page[page.length - 1]!.id : null,
    });
  });
  /** Values for the filter menus. */
  r.get("/facets", async (_req, res) => {
    const [actions, types, actors] = await Promise.all([
      prisma.auditLog.findMany({ distinct: ["action"], select: { action: true }, orderBy: { action: "asc" } }),
      prisma.auditLog.findMany({ distinct: ["targetType"], select: { targetType: true }, orderBy: { targetType: "asc" } }),
      prisma.auditLog.findMany({ distinct: ["actorId"], select: { actor: { select: { id: true, fullName: true } } }, where: { actorId: { not: null } } }),
    ]);
    res.json({ actions: actions.map((a) => a.action), targetTypes: types.map((t) => t.targetType),
      actors: actors.flatMap((a) => (a.actor ? [{ id: a.actor.id, name: a.actor.fullName }] : [])).sort((a, b) => a.name.localeCompare(b.name)) });
  });
  return r;
}
