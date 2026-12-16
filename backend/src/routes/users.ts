import { Router } from "express";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { createUserSchema, ROLES, ROLE_LABELS, userRoleChangeSchema } from "@freshflow/shared";
import { Prisma } from "../generated/prisma/index.js";
import { prisma } from "../db.js";
import { HttpError } from "../lib/http.js";
import { audit } from "../lib/audit.js";
import type { Env } from "../env.js";
import { BCRYPT_COST } from "./auth.js";

// Mounted behind requirePermission("user.manage") (see API_GUARDS). 0011: filters, password reset, role change.
// Never select passwordHash: admins can never see or recover passwords.
const publicFields = { id: true, fullName: true, email: true, username: true, status: true, mustChangePassword: true, createdAt: true, role: { select: { name: true } } } as const;
const idParam = z.object({ id: z.coerce.number().int().positive() });

export function userRoutes(env: Env) {
  const r = Router();

  const listQuery = z.object({ q: z.string().max(100).optional(), role: z.enum(ROLES).optional(), status: z.enum(["ACTIVE", "INACTIVE"]).optional() });
  r.get("/", async (req, res) => {
    const f = listQuery.parse(req.query);
    const q = f.q?.trim();
    const rows = await prisma.user.findMany({
      where: { ...(f.role ? { role: { name: f.role } } : {}), ...(f.status ? { status: f.status } : {}),
        ...(q ? { OR: [{ fullName: { contains: q } }, { email: { contains: q } }, { username: { contains: q } }] } : {}) },
      select: publicFields, orderBy: [{ status: "asc" }, { fullName: "asc" }], take: 1000,
    });
    res.json(rows.map(({ role, ...u }) => ({ ...u, role: role.name })));
  });

  /**
   * Reset to the temporary password (DEFAULT_PASSWORD from the server settings). The password is never returned or logged;
   * every open session of that account ends and the next sign-in forces a new password.
   */
  r.post("/:id/reset-password", async (req, res) => {
    const { id } = idParam.parse(req.params);
    if (id === req.user!.id) throw new HttpError(409, "Use Account > Change password for your own account.", "self_reset");
    const passwordHash = await bcrypt.hash(env.DEFAULT_PASSWORD, BCRYPT_COST);
    await prisma.$transaction(async (tx) => {
      const u = await tx.user.findUnique({ where: { id } });
      if (!u) throw new HttpError(404, "That account was not found.", "not_found");
      await tx.user.update({ where: { id }, data: { passwordHash, mustChangePassword: true, failedLogins: 0, lockedUntil: null, sessionVersion: { increment: 1 } } });
      await audit(tx, req, { actorId: req.user!.id, action: "user.password_reset", targetType: "User", targetId: id, summary: "temporary password set; sessions ended; change required at next sign-in" });
    });
    res.json({ ok: true });
  });

  /** Staff role change. Customers stay customers (their profile and orders depend on it). The last active admin keeps the role. */
  r.post("/:id/role", async (req, res) => {
    const { id } = idParam.parse(req.params);
    const { role } = userRoleChangeSchema.parse(req.body);
    if (id === req.user!.id) throw new HttpError(409, "Ask another administrator to change your own role.", "self_role");
    const out = await prisma.$transaction(async (tx) => {
      // Lock the admin rows so two demotions at once cannot both pass the "last admin" check.
      await tx.$queryRaw`SELECT u.id FROM \`User\` u JOIN \`Role\` r ON r.id = u.roleId WHERE r.name = 'ADMIN' FOR UPDATE`;
      const u = await tx.user.findUnique({ where: { id }, include: { role: true } });
      if (!u) throw new HttpError(404, "That account was not found.", "not_found");
      if (u.role.name === "CUSTOMER") throw new HttpError(409, "Customer accounts cannot be given a staff role. Create a staff account instead.", "customer_role");
      if (u.role.name === role) return u;
      if (u.role.name === "ADMIN" && u.status === "ACTIVE") {
        const admins = await tx.user.count({ where: { status: "ACTIVE", role: { name: "ADMIN" } } });
        if (admins <= 1) throw new HttpError(409, "This is the last active administrator. Add another administrator first.", "last_admin");
      }
      const next = await tx.role.findUniqueOrThrow({ where: { name: role } });
      // Session version bump: the account signs in again and gets the new role's screens and permissions.
      const updated = await tx.user.update({ where: { id }, data: { roleId: next.id, sessionVersion: { increment: 1 } }, include: { role: true } });
      await audit(tx, req, { actorId: req.user!.id, action: "user.role_changed", targetType: "User", targetId: id, summary: `role ${ROLE_LABELS[u.role.name as keyof typeof ROLE_LABELS]} -> ${ROLE_LABELS[role]}; sessions ended` });
      return updated;
    });
    res.json({ id: out.id, role: out.role.name });
  });

  r.post("/", async (req, res) => {
    const d = createUserSchema.parse(req.body);
    const role = await prisma.role.findUniqueOrThrow({ where: { name: d.role } });
    const passwordHash = await bcrypt.hash(env.DEFAULT_PASSWORD, BCRYPT_COST);
    try {
      const u = await prisma.$transaction(async (tx) => {
        const u = await tx.user.create({
          data: { roleId: role.id, fullName: d.fullName, email: d.email, username: d.username ?? null, passwordHash, mustChangePassword: true },
          select: publicFields,
        });
        await audit(tx, req, { actorId: req.user!.id, action: "user.created", targetType: "User", targetId: u.id, summary: `role=${d.role}; temporary password set` });
        return u;
      });
      res.status(201).json({ ...u, role: u.role.name });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
        const field = String((e.meta?.target as string | string[] | undefined) ?? "").includes("username") ? "username" : "email";
        throw new HttpError(409, "Please check the highlighted fields.", "duplicate", { [field]: [`That ${field} is already in use`] });
      }
      throw e;
    }
  });

  r.post("/:id/deactivate", async (req, res) => {
    const { id } = idParam.parse(req.params);
    if (id === req.user!.id) throw new HttpError(409, "You cannot deactivate your own account.", "self_deactivate");
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT u.id FROM \`User\` u JOIN \`Role\` r ON r.id = u.roleId WHERE r.name = 'ADMIN' FOR UPDATE`;
      const u = await tx.user.findUnique({ where: { id }, include: { role: true } });
      if (!u) throw new HttpError(404, "That account was not found.", "not_found");
      if (u.status === "INACTIVE") return;
      if (u.role.name === "ADMIN") {
        const admins = await tx.user.count({ where: { status: "ACTIVE", role: { name: "ADMIN" } } });
        if (admins <= 1) throw new HttpError(409, "This is the last active administrator. Add another administrator first.", "last_admin");
      }
      // Session version bump: any open session of this account stops working on its next request.
      await tx.user.update({ where: { id }, data: { status: "INACTIVE", sessionVersion: { increment: 1 } } });
      await audit(tx, req, { actorId: req.user!.id, action: "user.deactivated", targetType: "User", targetId: id, summary: "status ACTIVE -> INACTIVE" });
    });
    res.json({ ok: true });
  });

  r.post("/:id/activate", async (req, res) => {
    const { id } = idParam.parse(req.params);
    await prisma.$transaction(async (tx) => {
      const u = await tx.user.findUnique({ where: { id } });
      if (!u) throw new HttpError(404, "That account was not found.", "not_found");
      if (u.status === "ACTIVE") return;
      await tx.user.update({ where: { id }, data: { status: "ACTIVE", failedLogins: 0, lockedUntil: null } });
      await audit(tx, req, { actorId: req.user!.id, action: "user.activated", targetType: "User", targetId: id, summary: "status INACTIVE -> ACTIVE" });
    });
    res.json({ ok: true });
  });
  return r;
}
