import { Router } from "express";
import { z } from "zod";
import { posSaleSchema } from "@freshflow/shared";
import { HttpError } from "../lib/http.js";
import { manilaYYMMDD } from "../lib/order-no.js";
import { completeSale, findSale, posProducts, salesOfDay } from "../services/pos.js";

// Mounted behind requirePermission("pos.sell") (API_GUARDS): SALES and ADMIN by default.
const dayQuery = z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD").optional() });
const refParam = z.object({ reference: z.string().regex(/^POS-\d{6}-[2-9A-Z]{5}$/) });
const today = () => { const s = manilaYYMMDD(); return `20${s.slice(0, 2)}-${s.slice(2, 4)}-${s.slice(4, 6)}`; };

export function posRoutes() {
  const r = Router();
  r.get("/products", async (_req, res) => { res.json(await posProducts()); });

  r.post("/sales", async (req, res) => {
    const input = posSaleSchema.parse(req.body);
    const out = await completeSale({ id: req.user!.id }, input);
    res.status(out.replayed ? 200 : 201).json(out);
  });

  r.get("/sales", async (req, res) => {
    const { date } = dayQuery.parse(req.query);
    res.json(await salesOfDay(date ?? today()));
  });

  r.get("/sales/:reference", async (req, res) => {
    const p = refParam.safeParse(req.params);
    const sale = p.success ? await findSale(p.data.reference) : null;
    if (!sale) throw new HttpError(404, "We could not find that sale.", "not_found");
    res.json(sale);
  });
  // GET /api/pos (the area root) answers with a short index, so the guard test and a browser visit get a 200.
  r.get("/", (_req, res) => { res.json({ products: "/api/pos/products", sales: "/api/pos/sales" }); });
  return r;
}
