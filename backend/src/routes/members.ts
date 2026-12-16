import { Router } from "express";
import { z } from "zod";
import { MEMBER_STATUSES, MEMBERSHIP_TYPES, memberApplySchema, memberCreateSchema, memberStatusSchema, memberUpdateSchema } from "@freshflow/shared";
import { requirePermission } from "../middleware/auth.js";
import { applyForMembership, getMember, listMembers, myMembership, registerMember, setMemberStatus, updateMember } from "../services/members.js";

// Mounted behind requirePermission("member.view") (API_GUARDS /api/members). Changes need member.manage.
const idParam = z.object({ id: z.coerce.number().int().positive() });
const listQuery = z.object({ q: z.string().max(100).optional(), status: z.enum(MEMBER_STATUSES).optional(), type: z.enum(MEMBERSHIP_TYPES).optional() });

export function memberRoutes() {
  const r = Router();
  r.get("/", async (req, res) => { res.json(await listMembers(listQuery.parse(req.query))); });
  r.get("/:id", async (req, res) => { res.json(await getMember(idParam.parse(req.params).id)); });
  r.post("/", requirePermission("member.manage"), async (req, res) => {
    const out = await registerMember({ id: req.user!.id }, memberCreateSchema.parse(req.body));
    res.status(out.replayed ? 200 : 201).json({ ...out.member, replayed: out.replayed });
  });
  r.put("/:id", requirePermission("member.manage"), async (req, res) => {
    res.json(await updateMember({ id: req.user!.id }, idParam.parse(req.params).id, memberUpdateSchema.parse(req.body)));
  });
  r.post("/:id/status", requirePermission("member.manage"), async (req, res) => {
    const input = memberStatusSchema.parse(req.body);
    res.json(await setMemberStatus({ id: req.user!.id }, idParam.parse(req.params).id, input.to, input.reason));
  });
  return r;
}

/** /api/membership: the signed-in customer's own application only. */
export function membershipRoutes() {
  const r = Router();
  r.get("/", async (req, res) => { res.json(await myMembership(req.user!.id)); });
  r.post("/", async (req, res) => {
    const out = await applyForMembership(req.user!.id, memberApplySchema.parse(req.body));
    res.status(out.replayed ? 200 : 201).json(out);
  });
  return r;
}
