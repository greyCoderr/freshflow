import { Router, type Response } from "express";
import { z } from "zod";
import { ORDER_STATUSES, ORDER_STATUS_LABELS, reportRangeSchema } from "@freshflow/shared";
import { requirePermission } from "../middleware/auth.js";
import { dashboard, ordersReport, pesos, salesReport, stockReport, toCsv } from "../services/reports.js";
import { phDateOf } from "../lib/phdate.js";

// Mounted behind requirePermission("report.view") (API_GUARDS /api/reports).
// Member and employee lists come from /api/members and /api/employees, which keep their own permission checks (RA 10173).
const ordersQuery = z.intersection(reportRangeSchema, z.object({ status: z.enum(ORDER_STATUSES).optional() }));
const local = (iso: string) => new Date(iso).toLocaleString("en-PH", { timeZone: "Asia/Manila", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false });
const sendCsv = (res: Response, name: string, body: string) => {
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${name}"`);
  res.setHeader("Cache-Control", "no-store");
  res.send(body);
};

export function reportRoutes() {
  const r = Router();
  r.get("/dashboard", async (req, res) => { res.json(await dashboard({ canSeeOrders: req.user!.permissions.includes("order.manage") })); });

  r.get("/orders", async (req, res) => { res.json(await ordersReport(ordersQuery.parse(req.query), { withNames: req.user!.permissions.includes("order.manage") })); });
  r.get("/orders.csv", async (req, res) => {
    const f = ordersQuery.parse(req.query);
    const withNames = req.user!.permissions.includes("order.manage");
    const rep = await ordersReport(f, { withNames });
    const head = ["Order no.", "Placed (PH time)", "Status", "Fulfillment", "Items", "Total (PHP)", ...(withNames ? ["Customer"] : [])];
    const rows = rep.orders.map((o) => [o.orderNo, local(o.createdAt), ORDER_STATUS_LABELS[o.status], o.fulfillment, o.items, pesos(o.totalCentavos), ...(withNames ? [o.customer] : [])]);
    sendCsv(res, `freshflow-orders-${f.from}-to-${f.to}.csv`, toCsv(head, rows));
  });

  r.get("/sales", async (req, res) => { res.json(await salesReport(reportRangeSchema.parse(req.query))); });
  r.get("/sales.csv", async (req, res) => {
    const f = reportRangeSchema.parse(req.query);
    const rep = await salesReport(f);
    const rows = rep.lines.map((l) => [phDateOf(new Date(l.at)), local(l.at), l.source === "POS" ? "Counter (POS)" : "Online order (completed)", l.reference, l.payment, pesos(l.totalCentavos)]);
    sendCsv(res, `freshflow-sales-${f.from}-to-${f.to}.csv`, toCsv(["Date", "Time (PH)", "Source", "Reference", "Payment", "Amount (PHP)"], rows));
  });

  r.get("/stock", requirePermission("inventory.view"), async (req, res) => { res.json(await stockReport(reportRangeSchema.parse(req.query))); });
  return r;
}
