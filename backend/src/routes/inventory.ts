import { Router } from "express";
import { z } from "zod";
import { reorderLevelSchema, stockAdjustSchema, stockInSchema } from "@freshflow/shared";
import { requirePermission } from "../middleware/auth.js";
import { changeStock, inventoryList, setReorderLevel } from "../services/inventory.js";
import { reconcileInventory } from "../lib/reconcile.js";

// Mounted behind requirePermission("inventory.view") (API_GUARDS). Changing stock needs its own permission.
// There is no endpoint that sets a stock number directly: every change is a movement.
const productParam = z.object({ productId: z.coerce.number().int().positive() });

export function inventoryRoutes() {
  const r = Router();
  r.get("/", async (_req, res) => { res.json(await inventoryList()); });
  // Safety net: stored balances vs a replay of every movement. Admin-only (audit.view). Read-only.
  r.get("/reconcile", requirePermission("audit.view"), async (_req, res) => { res.json(await reconcileInventory()); });

  r.post("/stock-in", requirePermission("inventory.stock_in"), async (req, res) => {
    const input = stockInSchema.parse(req.body);
    const out = await changeStock({ id: req.user!.id, role: req.user!.role }, "STOCK_IN", input);
    res.status(out.replayed ? 200 : 201).json(out);
  });

  // BFDC-TBD (08 #6): PLANT_STAFF (and ADMIN) adjust by default.
  r.post("/adjust", requirePermission("inventory.adjust"), async (req, res) => {
    const input = stockAdjustSchema.parse(req.body);
    const out = await changeStock({ id: req.user!.id, role: req.user!.role }, "ADJUST", input);
    res.status(out.replayed ? 200 : 201).json(out);
  });

  r.put("/:productId/reorder-level", requirePermission("inventory.adjust"), async (req, res) => {
    const { productId } = productParam.parse(req.params);
    const { reorderLevel } = reorderLevelSchema.parse(req.body);
    res.json(await setReorderLevel({ id: req.user!.id }, productId, reorderLevel));
  });
  return r;
}
