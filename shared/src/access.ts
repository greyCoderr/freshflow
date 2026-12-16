import type { Permission, RoleName } from "./roles.js";

/** Plain-language role names for the UI. The server stores the code, never the label. */
export const ROLE_LABELS: Record<RoleName, string> = {
  CUSTOMER: "Customer",
  SALES: "Sales",
  PLANT_STAFF: "Plant Staff",
  MEMBERSHIP_HR: "Membership & HR",
  ADMIN: "Administrator",
};

/**
 * Every API area and the permission its router requires. The server mounts each router behind
 * `requirePermission(permission)` from this table, and the role tests walk the same table, so a
 * new area cannot be added without a guard. Finer checks (ownership, manage vs view) live in the routes.
 */
export const API_GUARDS = [
  { path: "/api/cart", permission: "order.place" },
  { path: "/api/orders", permission: "order.view_own" },
  { path: "/api/concerns", permission: "concern.submit" },
  { path: "/api/staff/orders", permission: "order.manage" },
  { path: "/api/pos", permission: "pos.sell" },
  { path: "/api/inventory", permission: "inventory.view" },
  { path: "/api/movements", permission: "movement.view" },
  // 0006: raw materials sit with inventory. Changing them needs inventory.stock_in (IN, new material) or inventory.adjust (OUT).
  { path: "/api/materials", permission: "inventory.view" },
  { path: "/api/staff/concerns", permission: "concern.respond" },
  { path: "/api/members", permission: "member.view" },
  // 0009: a customer's own membership application (self-service; the service also requires a customer profile).
  { path: "/api/membership", permission: "order.place" },
  { path: "/api/employees", permission: "employee.view" },
  { path: "/api/reports", permission: "report.view" },
  // Admin product catalog: add, edit, retire / restore. The public list stays at /api/products.
  { path: "/api/staff/products", permission: "product.manage" },
  { path: "/api/users", permission: "user.manage" },
  { path: "/api/roles", permission: "role.manage" },
  { path: "/api/audit", permission: "audit.view" },
] as const satisfies readonly { path: string; permission: Permission }[];

export const isStaffRole = (role: RoleName) => role !== "CUSTOMER";

/** Where a user lands after signing in. Staff go to the workspace, customers to the shop. */
export function homePathFor(role: RoleName): string {
  return isStaffRole(role) ? "/staff" : "/";
}

/** 0011: permissions as the Roles screen shows them, grouped by area, in plain words. */
export const PERMISSION_GROUPS: readonly { area: string; items: readonly { code: Permission; label: string }[] }[] = [
  { area: "Customer self-service", items: [
    { code: "order.place", label: "Order products online" }, { code: "order.view_own", label: "See own orders" }, { code: "concern.submit", label: "Send feedback and concerns" }] },
  { area: "Selling", items: [
    { code: "order.manage", label: "Handle online orders" }, { code: "order.cancel_late", label: "Cancel confirmed orders" },
    { code: "pos.sell", label: "Sell at the counter (POS)" }, { code: "concern.respond", label: "Answer feedback and concerns" }] },
  { area: "Stock", items: [
    { code: "inventory.view", label: "See inventory and raw materials" }, { code: "inventory.stock_in", label: "Record stock in" },
    { code: "inventory.adjust", label: "Adjust stock (spoilage, counts)" }, { code: "movement.view", label: "See stock movements" },
    { code: "product.manage", label: "Add and edit products and prices" }] },
  { area: "People (personal data)", items: [
    { code: "member.view", label: "See members" }, { code: "member.manage", label: "Register and change members" },
    { code: "employee.view", label: "See employees and HR records" }, { code: "employee.manage", label: "Add employees and HR records" }] },
  { area: "Office", items: [
    { code: "report.view", label: "See dashboard figures and reports" }, { code: "user.manage", label: "Manage user accounts" },
    { code: "role.manage", label: "Change role permissions" }, { code: "audit.view", label: "Read the audit log" }] },
];
/** Customer self-service permissions need a customer profile, so only the CUSTOMER role may hold them (and it may hold nothing else). */
export const CUSTOMER_ONLY_PERMISSIONS: readonly Permission[] = ["order.place", "order.view_own", "concern.submit"];

/**
 * Only same-site paths are accepted as a post-login destination (no open redirects).
 * Browsers read "/\host" and paths with tabs/newlines as "//host", so backslashes and control characters are refused too.
 */
export function safeNextPath(next: string | null | undefined): string | null {
  if (!next || !next.startsWith("/") || next.startsWith("//") || next.startsWith("/login")) return null;
  if (/[\\\u0000-\u001f\u007f]/.test(next)) return null;
  return next;
}
