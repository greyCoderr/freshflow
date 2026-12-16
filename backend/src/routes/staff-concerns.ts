import { Router } from "express";
import { z } from "zod";
import { CONCERN_STATUSES, concernRespondSchema, concernStatusSchema } from "@freshflow/shared";
import { respondToConcern, setConcernStatus, staffConcernDetail, staffListConcerns } from "../services/concerns.js";

// Mounted behind requirePermission("concern.respond") (API_GUARDS /api/staff/concerns): SALES and ADMIN by default.
const idParam = z.object({ id: z.coerce.number().int().positive() });
const listQuery = z.object({ status: z.enum(CONCERN_STATUSES).optional(), view: z.enum(["active", "all"]).optional(), q: z.string().max(100).optional() });

export function staffConcernRoutes() {
  const r = Router();
  r.get("/", async (req, res) => { res.json(await staffListConcerns(listQuery.parse(req.query))); });
  r.get("/:id", async (req, res) => { res.json(await staffConcernDetail(idParam.parse(req.params).id)); });
  r.post("/:id/respond", async (req, res) => {
    const { id } = idParam.parse(req.params);
    res.json(await respondToConcern({ id: req.user!.id, role: req.user!.role }, id, concernRespondSchema.parse(req.body)));
  });
  r.post("/:id/status", async (req, res) => {
    const { id } = idParam.parse(req.params);
    res.json(await setConcernStatus({ id: req.user!.id, role: req.user!.role }, id, concernStatusSchema.parse(req.body)));
  });
  return r;
}
