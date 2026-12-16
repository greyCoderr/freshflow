import { Router } from "express";
import { z } from "zod";
import { concernCreateSchema, concernReplySchema } from "@freshflow/shared";
import { createConcern, getOwnConcern, listOwnConcerns, replyOwnConcern } from "../services/concerns.js";

// Mounted behind requirePermission("concern.submit") (API_GUARDS /api/concerns). Customers only see their own.
const idParam = z.object({ id: z.coerce.number().int().positive() });

export function concernRoutes() {
  const r = Router();
  r.get("/", async (req, res) => { res.json(await listOwnConcerns(req.user!.id)); });
  r.post("/", async (req, res) => {
    const out = await createConcern(req.user!.id, concernCreateSchema.parse(req.body));
    res.status(out.replayed ? 200 : 201).json({ ...out.concern, replayed: out.replayed });
  });
  r.get("/:id", async (req, res) => {
    const p = idParam.safeParse(req.params);
    if (!p.success) return res.status(404).json({ error: "We could not find that concern.", code: "not_found" });
    res.json(await getOwnConcern(req.user!.id, p.data.id));
  });
  r.post("/:id/reply", async (req, res) => {
    const { id } = idParam.parse(req.params);
    res.json(await replyOwnConcern(req.user!.id, id, concernReplySchema.parse(req.body)));
  });
  return r;
}
