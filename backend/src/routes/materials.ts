import { Router } from "express";
import { z } from "zod";
import { materialCreateSchema, materialMovementSchema } from "@freshflow/shared";
import { Prisma } from "../generated/prisma/index.js";
import { prisma } from "../db.js";
import { requirePermission } from "../middleware/auth.js";
import { HttpError } from "../lib/http.js";
import { audit } from "../lib/audit.js";
import { isUniqueViolation, STOCK_TX, withTxRetry } from "../lib/tx.js";

// Mounted behind requirePermission("inventory.view") (API_GUARDS /api/materials).
// BFDC-TBD (08 #11): raw-material list, units and reorder levels come from BFDC; the list starts empty.
const idParam = z.object({ id: z.coerce.number().int().positive() });
const D = Prisma.Decimal;

function view(m: { id: number; name: string; unit: string; quantity: Prisma.Decimal; reorderLevel: Prisma.Decimal; lastReceived: Date | null; createdAt: Date }) {
  const q = new D(m.quantity), r = new D(m.reorderLevel);
  return { id: m.id, name: m.name, unit: m.unit, quantity: q.toFixed(3), reorderLevel: r.toFixed(3),
    level: q.lte(0) ? "OUT" : q.lte(r) ? "LOW" : "OK", lastReceived: m.lastReceived ? m.lastReceived.toISOString().slice(0, 10) : null };
}

export function materialRoutes() {
  const r = Router();
  r.get("/", async (_req, res) => {
    res.json((await prisma.rawMaterial.findMany({ orderBy: { name: "asc" } })).map(view));
  });

  r.get("/:id/movements", async (req, res) => {
    const { id } = idParam.parse(req.params);
    const rows = await prisma.materialMovement.findMany({ where: { materialId: id }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 100, include: { actor: { select: { fullName: true } } } });
    res.json(rows.map((m) => ({ id: m.id, direction: m.direction, quantity: new D(m.quantity).toFixed(3), reason: m.reason, reference: m.reference, actorName: m.actor?.fullName ?? null, createdAt: m.createdAt.toISOString() })));
  });

  r.post("/", requirePermission("inventory.stock_in"), async (req, res) => {
    const input = materialCreateSchema.parse(req.body);
    try {
      const m = await prisma.$transaction(async (tx) => {
        // Starts at 0; the first delivery is recorded as an IN movement so every quantity has a history.
        const m = await tx.rawMaterial.create({ data: { name: input.name, unit: input.unit, reorderLevel: new D(input.reorderLevel) } });
        await audit(tx, null, { actorId: req.user!.id, action: "material.created", targetType: "RawMaterial", targetId: m.id, summary: `${m.name} (${m.unit})` });
        return m;
      });
      res.status(201).json(view(m));
    } catch (e) {
      if (isUniqueViolation(e)) throw new HttpError(409, "A raw material with that name already exists.", "duplicate", { name: ["Already in the list"] });
      throw e;
    }
  });

  // IN needs inventory.stock_in, OUT needs inventory.adjust. The quantity can never go below 0.
  r.post("/:id/movement", async (req, res, next) => {
    const input = materialMovementSchema.parse(req.body);
    return requirePermission(input.direction === "IN" ? "inventory.stock_in" : "inventory.adjust")(req, res, async (err?: unknown) => {
      if (err) return next(err);
      try {
        const { id } = idParam.parse(req.params);
        res.json(await materialMovement(req.user!.id, id, input));
      } catch (e) { next(e); }
    });
  });
  return r;
}

async function materialMovement(actorId: number, id: number, input: z.infer<typeof materialMovementSchema>) {
  const prior = async (db: Prisma.TransactionClient | typeof prisma) => {
    const p = await db.materialMovement.findUnique({ where: { operationKey: input.operationKey }, include: { material: true } });
    if (!p) return null;
    if (p.materialId !== id) throw new HttpError(409, "This request was already used for another entry. Reload the page and try again.", "operation_key_conflict");
    return { material: view(p.material), replayed: true };
  };
  const early = await prior(prisma);
  if (early) return early;
  try {
    return await withTxRetry(() => prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ quantity: string }[]>`SELECT CAST(\`quantity\` AS CHAR) AS quantity FROM \`RawMaterial\` WHERE \`id\` = ${id} FOR UPDATE`;
      if (!rows[0]) throw new HttpError(404, "We could not find that raw material.", "not_found");
      const again = await prior(tx);
      if (again) return again;
      const current = new D(rows[0].quantity), q = new D(input.quantity);
      const next = input.direction === "IN" ? current.plus(q) : current.minus(q);
      if (next.lt(0)) {
        throw new HttpError(409, `Only ${current.toFixed(3)} on hand. You cannot take out more than that.`, "below_zero", { quantity: [`At most ${current.toFixed(3)}`] });
      }
      await tx.materialMovement.create({ data: { materialId: id, direction: input.direction, quantity: q, reason: input.reason, reference: input.reference || null, actorId, operationKey: input.operationKey } });
      const m = await tx.rawMaterial.update({ where: { id }, data: { quantity: next, ...(input.direction === "IN" ? { lastReceived: new Date() } : {}) } });
      await audit(tx, null, { actorId, action: "material.movement", targetType: "RawMaterial", targetId: id, summary: `${input.direction} ${q.toFixed(3)}; ${current.toFixed(3)} -> ${next.toFixed(3)}; reason: ${input.reason}` });
      return { material: view(m), replayed: false };
    }, STOCK_TX));
  } catch (e) {
    if (!isUniqueViolation(e)) throw e;
    const p = await prior(prisma);
    if (p) return p;
    throw e;
  }
}
