import { Router } from "express";
import rateLimit from "express-rate-limit";
import type { Env } from "../env.js";
import { z } from "zod";
import { cancelOrderSchema, checkoutSchema } from "@freshflow/shared";
import { requirePermission } from "../middleware/auth.js";
import { HttpError } from "../lib/http.js";
import { findCustomerOrder, listCustomerOrders, placeOrder } from "../services/checkout.js";
import { moveOrder } from "../services/orders.js";

// Mounted behind requirePermission("order.view_own") (API_GUARDS). Placing and cancelling also need order.place.
// Every lookup is scoped to the signed-in customer: another customer's order answers 404, like a missing one.
const orderNoParam = z.object({ orderNo: z.string().regex(/^FF-\d{6}-[2-9A-Z]{5}$/) });
const missing = () => new HttpError(404, "We could not find that order in your account.", "not_found");

export function orderRoutes(env: Pick<Env, "CHECKOUT_RATE_LIMIT">) {
  const r = Router();
  // Fair use: checkout attempts per signed-in user (not per IP, so a shared office connection is not punished).
  const checkoutLimiter = rateLimit({
    windowMs: 15 * 60_000, limit: env.CHECKOUT_RATE_LIMIT, standardHeaders: true, legacyHeaders: false,
    keyGenerator: (req) => `user:${req.user!.id}`,
    handler: (_req, res) => { res.status(429).json({ error: "Too many order attempts. Wait a few minutes, then try again. Your cart is kept.", code: "rate_limited" }); },
  });

  r.get("/", async (req, res) => { res.json(await listCustomerOrders(req.user!.id)); });

  r.post("/", requirePermission("order.place"), checkoutLimiter, async (req, res) => {
    const input = checkoutSchema.parse(req.body);
    const { order, replayed } = await placeOrder({ id: req.user!.id, role: req.user!.role }, input);
    // A repeated submit with the same operationKey gets the first result back, with 200 instead of 201.
    res.status(replayed ? 200 : 201).json({ ...order, replayed });
  });

  r.get("/:orderNo", async (req, res) => {
    const p = orderNoParam.safeParse(req.params);
    const order = p.success ? await findCustomerOrder(req.user!.id, p.data.orderNo) : null;
    if (!order) throw missing();
    res.json(order);
  });

  // BFDC-TBD (08 #3): only while NEW. Releases the reservation in the same transaction. Idempotent by operationKey.
  r.post("/:orderNo/cancel", requirePermission("order.place"), async (req, res) => {
    const p = orderNoParam.safeParse(req.params);
    if (!p.success) throw missing();
    const input = cancelOrderSchema.parse(req.body);
    const u = req.user!;
    const { replayed } = await moveOrder({ id: u.id, role: u.role, permissions: u.permissions }, { kind: "customer", userId: u.id },
      { where: { orderNo: p.data.orderNo }, to: "CANCELLED", reason: input.reason, operationKey: input.operationKey });
    res.json({ ...(await findCustomerOrder(u.id, p.data.orderNo))!, replayed });
  });
  return r;
}
