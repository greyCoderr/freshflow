import { z } from "zod";
import { PERMISSIONS } from "./roles.js";

export const PH_MOBILE = /^(09|\+639)\d{9}$/;

export const passwordSchema = z.string().min(8, "Use at least 8 characters").max(200);
export const loginSchema = z.object({ identifier: z.string().trim().min(1).max(120), password: z.string().min(1).max(200) });
export const registerSchema = z.object({
  fullName: z.string().trim().min(2).max(120),
  email: z.string().trim().toLowerCase().email().max(160),
  contactNumber: z.string().trim().regex(PH_MOBILE, "Use a valid PH mobile number"),
  password: passwordSchema,
});
export const changePasswordSchema = z.object({ currentPassword: z.string().min(1).max(200), newPassword: passwordSchema })
  .refine((v) => v.newPassword !== v.currentPassword, { path: ["newPassword"], message: "Choose a password different from the current one" });
/** Admin creates staff/admin accounts. The password is never sent: the server sets DEFAULT_PASSWORD and forces a change. */
export const createUserSchema = z.object({
  fullName: z.string().trim().min(2).max(120),
  email: z.string().trim().toLowerCase().email().max(160),
  username: z.string().trim().regex(/^[a-zA-Z0-9._-]{3,60}$/, "3 to 60 letters, numbers, dot, dash or underscore").optional(),
  role: z.enum(["SALES", "PLANT_STAFF", "MEMBERSHIP_HR", "ADMIN"]),
});
export const quantitySchema = z.number({ invalid_type_error: "Enter a whole number" }).int("Enter a whole number").positive("Enter at least 1").max(1000, "That is more than we can take in one order");
/** Add to cart: the quantity is added to what is already in the cart. */
export const cartLineSchema = z.object({ productId: z.number().int().positive(), quantity: quantitySchema });
/** Change a cart line: the quantity replaces what is in the cart. Remove a line with DELETE, not quantity 0. */
export const cartQuantitySchema = z.object({ quantity: quantitySchema });
/**
 * Checkout. Unknown keys (prices, totals, status, customerId...) are stripped: the server reads the cart
 * and current prices itself. `expectedTotalCentavos` is the total the customer saw; if the server's
 * total differs, the order is refused with `price_changed` so the customer reviews the new total.
 */
export const checkoutSchema = z.object({
  operationKey: z.string().uuid(),
  contactName: z.string().trim().min(2, "Enter the name for this order").max(120),
  contactNumber: z.string().trim().regex(PH_MOBILE, "Use a valid PH mobile number, e.g. 09171234567"),
  fulfillment: z.enum(["PICKUP", "DELIVERY"]),
  address: z.string().trim().max(300).optional(),
  note: z.string().trim().max(300).optional(),
  expectedTotalCentavos: z.number().int().nonnegative(),
}).refine((v) => v.fulfillment !== "DELIVERY" || !!v.address, { path: ["address"], message: "Address is required for delivery" });
export type LoginInput = z.infer<typeof loginSchema>;
export type RegisterInput = z.infer<typeof registerSchema>;
export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;
export type CreateUserInput = z.infer<typeof createUserSchema>;
export type CheckoutInput = z.infer<typeof checkoutSchema>;
export type CartLineInput = z.infer<typeof cartLineSchema>;

/** Customer cancels their own order (only while NEW). The reason is required and shown to staff. */
export const cancelOrderSchema = z.object({
  operationKey: z.string().uuid(),
  reason: z.string().trim().min(3, "Tell us briefly why you are cancelling").max(300),
});
export type CancelOrderInput = z.infer<typeof cancelOrderSchema>;

/** Staff moves an order. Whether `to` is allowed is decided on the server from the current status. */
export const orderStatusChangeSchema = z.object({
  operationKey: z.string().uuid(),
  to: z.enum(["NEW", "CONFIRMED", "PREPARING", "READY_FOR_PICKUP", "OUT_FOR_DELIVERY", "COMPLETED", "REJECTED", "CANCELLED"]),
  reason: z.string().trim().max(300).optional(),
});
export type OrderStatusChangeInput = z.infer<typeof orderStatusChangeSchema>;

/* 0006: inventory. Stock numbers change only through these requests, each written as one movement. */
const stockQty = z.number({ invalid_type_error: "Enter a whole number" }).int("Enter a whole number").positive("Enter at least 1").max(100_000, "That is more than one entry can record");
const stockReason = z.string().trim().min(3, "Say why, in a few words").max(300);
const stockReference = z.string().trim().max(40).optional();
/** The form must send confirm: true, so a stray request cannot move stock without the confirmation step. */
const confirmed = z.literal(true, { errorMap: () => ({ message: "Tick the box to confirm" }) });
export const stockInSchema = z.object({
  operationKey: z.string().uuid(), productId: z.number().int().positive(), quantity: stockQty,
  reason: stockReason, reference: stockReference, confirm: confirmed,
});
export const stockAdjustSchema = stockInSchema.extend({ direction: z.enum(["IN", "OUT"]) });
export type StockInInput = z.infer<typeof stockInSchema>;
export type StockAdjustInput = z.infer<typeof stockAdjustSchema>;
export const reorderLevelSchema = z.object({ reorderLevel: z.number().int().min(0).max(100_000) });

/** Raw-material quantities have up to 3 decimals (kg, L). Sent as a string or number, kept exact as a string. */
export const materialQty = z.union([z.string(), z.number()]).transform((v) => String(v).trim())
  .refine((s) => /^\d{1,9}(\.\d{1,3})?$/.test(s), "Enter a number with up to 3 decimals");
export const materialCreateSchema = z.object({
  name: z.string().trim().min(2).max(100), unit: z.string().trim().min(1).max(20),
  reorderLevel: materialQty.default("0"),
});
export const materialMovementSchema = z.object({
  operationKey: z.string().uuid(), direction: z.enum(["IN", "OUT"]),
  quantity: materialQty.refine((s) => Number(s) > 0, "Enter more than 0"),
  reason: stockReason, reference: stockReference,
});
export type MaterialMovementInput = z.infer<typeof materialMovementSchema>;

/* 0007: POS. The client sends only products, quantities and the cash handed over; the server prices everything. */
export const MAX_SALE_LINES = 50;
export const posSaleSchema = z.object({
  operationKey: z.string().uuid(),
  items: z.array(z.object({ productId: z.number().int().positive(), quantity: quantitySchema })).min(1, "Add at least one product").max(MAX_SALE_LINES),
  /** BFDC-TBD (08 #5): cash only. Integer centavos. */
  amountPaidCentavos: z.number({ invalid_type_error: "Enter the cash received" }).int().nonnegative().max(100_000_000),
});
export type PosSaleInput = z.infer<typeof posSaleSchema>;

/* Admin products (product.manage). Price is integer centavos; orders and sales keep their own snapshots, so editing
   a price never changes past totals. Stock is NOT set here: a new product starts at 0 and gets stock through Stock In. */
const optionalText = (max: number) => z.string().trim().max(max).optional().transform((s) => (s ? s : null));
/** Only https links or a site path such as /images/milk.jpg, so a stored link can never run script. */
const imageUrl = z.string().trim().max(300).optional()
  .refine((s) => !s || /^https:\/\/[^\s"'<>]+$/i.test(s) || /^\/[^\s"'<>]*$/.test(s), "Use an https:// link or a path starting with /")
  .transform((s) => (s ? s : null));
export const productFieldsSchema = z.object({
  name: z.string().trim().min(2, "Enter at least 2 characters").max(100),
  category: z.string().trim().min(2, "Enter a category").max(60),
  unit: z.string().trim().min(1, "Enter the unit, e.g. 1 L bottle").max(20),
  description: optionalText(400),
  imageUrl,
  priceCentavos: z.number({ invalid_type_error: "Enter a price" }).int().min(1, "Enter a price above ₱0.00").max(10_000_000, "That price is too high"),
});
export const productCreateSchema = productFieldsSchema.extend({
  reorderLevel: z.number().int().min(0).max(100_000).default(0),
});
export type ProductFieldsInput = z.infer<typeof productFieldsSchema>;
export type ProductCreateInput = z.infer<typeof productCreateSchema>;

/* 0008: feedback and concerns. Customers send their own; staff with concern.respond answer. */
const concernMessage = z.string().trim().min(5, "Write at least a few words").max(2000, "Keep it under 2,000 characters");
export const concernCreateSchema = z.object({
  operationKey: z.string().uuid(),
  kind: z.enum(["FEEDBACK", "CONCERN"], { errorMap: () => ({ message: "Choose Feedback or Concern" }) }),
  subject: z.string().trim().min(3, "Enter a short subject").max(120),
  message: concernMessage,
  /** Optional: one of the customer's OWN orders. Checked on the server. */
  orderNo: z.string().trim().regex(/^FF-\d{6}-[2-9A-Z]{5}$/, "Choose one of your orders").optional().or(z.literal("").transform(() => undefined)),
});
export const concernReplySchema = z.object({ operationKey: z.string().uuid(), message: concernMessage });
export const concernRespondSchema = z.object({ operationKey: z.string().uuid(), message: concernMessage });
/** Responded is reached only by sending a response; this moves to In Review or Resolved. */
export const concernStatusSchema = z.object({
  operationKey: z.string().uuid(), to: z.enum(["IN_REVIEW", "RESOLVED"]), note: z.string().trim().max(300).optional(),
});
export type ConcernCreateInput = z.infer<typeof concernCreateSchema>;

/* 0009: membership profiling (docs/09). BFDC-TBD (08 #9): types confirmed as Farmer-Member, Cooperative, Associate. */
export const MEMBERSHIP_TYPES = ["Farmer-Member", "Cooperative", "Associate"] as const;
export const MEMBER_STATUSES = ["PENDING", "ACTIVE", "INACTIVE"] as const;
export type MemberStatus = (typeof MEMBER_STATUSES)[number];
export const MEMBER_STATUS_LABELS: Record<MemberStatus, string> = { PENDING: "Pending", ACTIVE: "Active", INACTIVE: "Inactive" };
const personName = z.string().trim().min(2, "Enter the full name").max(120);
const phPhone = z.string().trim().regex(PH_MOBILE, "Use a valid PH mobile number, e.g. 09171234567");
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2026-12-16").refine((s) => !Number.isNaN(Date.parse(s)), "Not a real date");
export const memberFieldsSchema = z.object({
  fullName: personName,
  address: z.string().trim().max(300).optional().transform((s) => s || null),
  contactNumber: phPhone.optional().or(z.literal("").transform(() => undefined)).transform((s) => s ?? null),
  membershipType: z.enum(MEMBERSHIP_TYPES, { errorMap: () => ({ message: "Choose a membership type" }) }),
});
export const memberCreateSchema = memberFieldsSchema.extend({
  operationKey: z.string().uuid(),
  membershipDate: isoDate.optional(),
  /** The form shows possible duplicates (same name and contact number) and sends true once the user confirms. */
  confirmDuplicate: z.boolean().optional(),
});
export const memberUpdateSchema = memberFieldsSchema.extend({ membershipDate: isoDate });
export const memberApplySchema = memberFieldsSchema.extend({ operationKey: z.string().uuid(), address: z.string().trim().min(5, "Enter your address").max(300), contactNumber: phPhone });
export const memberStatusSchema = z.object({ to: z.enum(["ACTIVE", "INACTIVE"]), reason: z.string().trim().max(300).optional() });
export { isoDate, phPhone };

/* 0010: human resources (docs/09). BFDC-TBD (08 #10): record types and departments to confirm with BFDC. */
export const EMPLOYMENT_STATUSES = ["ACTIVE", "ON_LEAVE", "RESIGNED", "TERMINATED"] as const;
export type EmploymentStatus = (typeof EMPLOYMENT_STATUSES)[number];
export const EMPLOYMENT_STATUS_LABELS: Record<EmploymentStatus, string> = { ACTIVE: "Active", ON_LEAVE: "On leave", RESIGNED: "Resigned", TERMINATED: "Terminated" };
export const HR_RECORD_TYPES = ["Memo", "Leave", "Training", "Evaluation", "Other"] as const;
export const employeeFieldsSchema = z.object({
  fullName: personName,
  position: z.string().trim().min(2, "Enter the position").max(80),
  department: z.string().trim().min(2, "Enter the department").max(80),
  contactNumber: phPhone.optional().or(z.literal("").transform(() => undefined)).transform((s) => s ?? null),
  dateHired: isoDate,
  /** Optional link to a staff login (one employee per account). null clears it. */
  userId: z.number().int().positive().nullable().optional(),
});
export const employeeCreateSchema = employeeFieldsSchema.extend({ operationKey: z.string().uuid() });
export const employeeUpdateSchema = employeeFieldsSchema;
export const employeeStatusSchema = z.object({ to: z.enum(EMPLOYMENT_STATUSES), reason: z.string().trim().max(300).optional() });
export const hrRecordCreateSchema = z.object({
  operationKey: z.string().uuid(),
  recordType: z.enum(HR_RECORD_TYPES, { errorMap: () => ({ message: "Choose a record type" }) }),
  description: z.string().trim().min(3, "Describe the record").max(4000),
  recordDate: isoDate,
});

/* 0011: admin area. */
export const userRoleChangeSchema = z.object({ role: z.enum(["SALES", "PLANT_STAFF", "MEMBERSHIP_HR", "ADMIN"], { errorMap: () => ({ message: "Choose a staff role" }) }) });
export const rolePermissionsSchema = z.object({ permissions: z.array(z.enum(PERMISSIONS)).max(PERMISSIONS.length) });
export const auditQuerySchema = z.object({
  actorId: z.coerce.number().int().positive().optional(),
  action: z.string().max(60).optional(),
  targetType: z.string().max(40).optional(),
  targetId: z.string().max(40).optional(),
  from: isoDate.optional(), to: isoDate.optional(),
  before: z.coerce.number().int().positive().optional(),
});

/* 0012: reports. Inclusive Philippine dates; at most 366 days per report. */
export const reportRangeSchema = z.object({ from: isoDate, to: isoDate })
  .refine((r) => r.from <= r.to, { message: "The start date must be on or before the end date", path: ["to"] })
  .refine((r) => (Date.parse(r.to) - Date.parse(r.from)) / 86_400_000 <= 366, { message: "Choose at most one year", path: ["to"] });
