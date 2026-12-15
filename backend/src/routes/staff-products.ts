import { Router } from "express";
import { z } from "zod";
import { formatPeso, productCreateSchema, productFieldsSchema, stockLevel, availableStock } from "@freshflow/shared";
import { prisma } from "../db.js";
import { HttpError } from "../lib/http.js";
import { audit } from "../lib/audit.js";

// Mounted behind requirePermission("product.manage") (API_GUARDS /api/staff/products). ADMIN by default.
// Products are never deleted (orders, sales and movements point at them): they are retired and can be restored.
// Stock is never set here. A new product starts at 0 and gets stock through Inventory > Stock In (a STOCK_IN movement).
// BFDC-TBD (08 #8): final product list, categories, units and prices come from BFDC.
const idParam = z.object({ id: z.coerce.number().int().positive() });

type Row = Awaited<ReturnType<typeof load>>[number];
const load = () => prisma.product.findMany({ include: { balance: true }, orderBy: [{ isActive: "desc" }, { name: "asc" }] });
function view(p: Row) {
  const physical = p.balance?.physicalStock ?? 0, reserved = p.balance?.reservedStock ?? 0, reorderLevel = p.balance?.reorderLevel ?? 0;
  const available = Math.max(0, availableStock(physical, reserved));
  return { id: p.id, name: p.name, category: p.category, unit: p.unit, description: p.description, imageUrl: p.imageUrl,
    priceCentavos: p.priceCentavos, isActive: p.isActive, physical, reserved, available, reorderLevel,
    level: stockLevel(available, reorderLevel), createdAt: p.createdAt.toISOString() };
}
const one = async (id: number) => {
  const p = await prisma.product.findUnique({ where: { id }, include: { balance: true } });
  if (!p) throw new HttpError(404, "We could not find that product.", "not_found");
  return p;
};
/** MySQL's default collation compares names without case, so "fresh milk" counts as a duplicate of "Fresh Milk". */
async function assertNameFree(name: string, exceptId?: number) {
  const clash = await prisma.product.findFirst({ where: { name, ...(exceptId ? { NOT: { id: exceptId } } : {}) } });
  if (clash) throw new HttpError(409, "A product with that name already exists.", "duplicate", { name: [clash.isActive ? "Already in the catalog" : "Already in the catalog (retired). Restore it instead."] });
}

export function staffProductRoutes() {
  const r = Router();

  r.get("/", async (_req, res) => { res.json((await load()).map(view)); });
  r.get("/:id", async (req, res) => { res.json(view(await one(idParam.parse(req.params).id))); });

  r.post("/", async (req, res) => {
    const input = productCreateSchema.parse(req.body);
    await assertNameFree(input.name);
    const created = await prisma.$transaction(async (tx) => {
      const p = await tx.product.create({
        data: { name: input.name, category: input.category, unit: input.unit, description: input.description, imageUrl: input.imageUrl,
          priceCentavos: input.priceCentavos, balance: { create: { physicalStock: 0, reservedStock: 0, reorderLevel: input.reorderLevel } } },
        include: { balance: true },
      });
      await audit(tx, req, { actorId: req.user!.id, action: "product.created", targetType: "Product", targetId: p.id,
        summary: `${p.name} (${p.unit}) at ${formatPeso(p.priceCentavos)}` });
      return p;
    });
    res.status(201).json(view(created));
  });

  r.put("/:id", async (req, res) => {
    const { id } = idParam.parse(req.params);
    const input = productFieldsSchema.parse(req.body);
    const before = await one(id);
    await assertNameFree(input.name, id);
    const changed = (Object.keys(input) as (keyof typeof input)[]).filter((k) => (before[k] ?? null) !== (input[k] ?? null));
    if (!changed.length) return res.json(view(before));
    const after = await prisma.$transaction(async (tx) => {
      const p = await tx.product.update({ where: { id }, data: input, include: { balance: true } });
      const price = changed.includes("priceCentavos") ? `; price ${formatPeso(before.priceCentavos)} -> ${formatPeso(p.priceCentavos)}` : "";
      await audit(tx, req, { actorId: req.user!.id, action: "product.updated", targetType: "Product", targetId: id,
        summary: `${p.name}: changed ${changed.join(", ")}${price}` });
      return p;
    });
    res.json(view(after));
  });

  // Retire: hidden from the shop and POS, refused in carts and checkout. Open orders keep their snapshots and carry on.
  for (const [path, isActive] of [["retire", false], ["restore", true]] as const) {
    r.post(`/:id/${path}`, async (req, res) => {
      const { id } = idParam.parse(req.params);
      const before = await one(id);
      if (before.isActive === isActive) return res.json(view(before));
      const after = await prisma.$transaction(async (tx) => {
        const p = await tx.product.update({ where: { id }, data: { isActive }, include: { balance: true } });
        await audit(tx, req, { actorId: req.user!.id, action: isActive ? "product.restored" : "product.retired", targetType: "Product", targetId: id, summary: p.name });
        return p;
      });
      res.json(view(after));
    });
  }
  return r;
}
