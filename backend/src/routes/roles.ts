import { Router } from "express";
import { z } from "zod";
import { CUSTOMER_ONLY_PERMISSIONS, PERMISSIONS, ROLES, ROLE_LABELS, rolePermissionsSchema, type Permission, type RoleName } from "@freshflow/shared";
import { prisma } from "../db.js";
import { HttpError } from "../lib/http.js";
import { audit } from "../lib/audit.js";

// Mounted behind requirePermission("role.manage") (API_GUARDS /api/roles).
// ADMIN always keeps every permission (also enforced in loadUser). Changes apply on each user's next request.
export function roleRoutes() {
  const r = Router();
  r.get("/", async (_req, res) => {
    const roles = await prisma.role.findMany({ include: { permissions: { include: { permission: true } }, _count: { select: { users: true } } } });
    const order = new Map(ROLES.map((n, i) => [n, i]));
    res.json({ roles: roles
      .filter((x) => order.has(x.name as RoleName))
      .sort((a, b) => order.get(a.name as RoleName)! - order.get(b.name as RoleName)!)
      .map((x) => ({ name: x.name as RoleName, label: ROLE_LABELS[x.name as RoleName], users: x._count.users, locked: x.name === "ADMIN",
        permissions: x.name === "ADMIN" ? [...PERMISSIONS] : x.permissions.map((p) => p.permission.code as Permission).filter((c) => (PERMISSIONS as readonly string[]).includes(c)) })) });
  });

  r.put("/:name", async (req, res) => {
    const name = z.enum(ROLES).parse(req.params.name);
    const wanted = [...new Set(rolePermissionsSchema.parse(req.body).permissions)];
    if (name === "ADMIN") throw new HttpError(409, "The Administrator role always has every permission.", "admin_locked");
    const bad = name === "CUSTOMER" ? wanted.filter((p) => !CUSTOMER_ONLY_PERMISSIONS.includes(p)) : wanted.filter((p) => CUSTOMER_ONLY_PERMISSIONS.includes(p));
    if (bad.length) throw new HttpError(400, name === "CUSTOMER" ? "Customers can only have the customer self-service permissions." : "Customer self-service permissions are only for the Customer role.", "invalid_permissions", { permissions: bad });
    const out = await prisma.$transaction(async (tx) => {
      const role = await tx.role.findUniqueOrThrow({ where: { name } });
      await tx.$queryRaw`SELECT id FROM \`Role\` WHERE id = ${role.id} FOR UPDATE`; // one editor at a time per role
      const before = (await tx.rolePermission.findMany({ where: { roleId: role.id }, include: { permission: true } })).map((p) => p.permission.code as Permission);
      const added = wanted.filter((p) => !before.includes(p));
      const removed = before.filter((p) => !wanted.includes(p));
      if (!added.length && !removed.length) return { added, removed };
      const ids = new Map((await tx.permission.findMany()).map((p) => [p.code, p.id]));
      if (removed.length) await tx.rolePermission.deleteMany({ where: { roleId: role.id, permissionId: { in: removed.map((c) => ids.get(c)!) } } });
      if (added.length) await tx.rolePermission.createMany({ data: added.map((c) => ({ roleId: role.id, permissionId: ids.get(c)! })) });
      await audit(tx, req, { actorId: req.user!.id, action: "role.permissions_changed", targetType: "Role", targetId: name,
        summary: [added.length && `added ${added.join(", ")}`, removed.length && `removed ${removed.join(", ")}`].filter(Boolean).join("; ") });
      return { added, removed };
    });
    res.json({ name, permissions: wanted, ...out });
  });
  return r;
}
