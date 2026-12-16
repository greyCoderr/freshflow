import { Router, type Express } from "express";
import { API_GUARDS } from "@freshflow/shared";
import { requirePermission } from "../middleware/auth.js";
import type { Env } from "../env.js";
import { userRoutes } from "./users.js";
import { cartRoutes } from "./cart.js";
import { orderRoutes } from "./orders.js";
import { staffOrderRoutes } from "./staff-orders.js";
import { inventoryRoutes } from "./inventory.js";
import { movementRoutes } from "./movements.js";
import { materialRoutes } from "./materials.js";
import { posRoutes } from "./pos.js";
import { staffProductRoutes } from "./staff-products.js";
import { concernRoutes } from "./concerns.js";
import { staffConcernRoutes } from "./staff-concerns.js";
import { memberRoutes, membershipRoutes } from "./members.js";
import { employeeRoutes } from "./employees.js";
import { roleRoutes } from "./roles.js";
import { auditRoutes } from "./audit.js";
import { reportRoutes } from "./reports.js";

/** Areas not built yet still sit behind their permission guard, so access rules are fixed (and tested) now. */
const notBuilt = Router().use((_req, res) => { res.status(501).json({ error: "This section is not available yet.", code: "not_built" }); });

export function mountGuardedAreas(app: Express, env: Env) {
  const built: Partial<Record<(typeof API_GUARDS)[number]["path"], Router>> = {
    "/api/users": userRoutes(env),
    "/api/cart": cartRoutes(),
    "/api/orders": orderRoutes(env),
    "/api/staff/orders": staffOrderRoutes(),
    "/api/inventory": inventoryRoutes(),
    "/api/movements": movementRoutes(),
    "/api/materials": materialRoutes(),
    "/api/pos": posRoutes(),
    "/api/staff/products": staffProductRoutes(),
    "/api/concerns": concernRoutes(),
    "/api/staff/concerns": staffConcernRoutes(),
    "/api/members": memberRoutes(),
    "/api/membership": membershipRoutes(),
    "/api/employees": employeeRoutes(),
    "/api/roles": roleRoutes(),
    "/api/audit": auditRoutes(),
    "/api/reports": reportRoutes(),
  };
  for (const g of API_GUARDS) app.use(g.path, requirePermission(g.permission), built[g.path] ?? notBuilt);
}
