export const ORDER_STATUSES = ["NEW","CONFIRMED","PREPARING","READY_FOR_PICKUP","OUT_FOR_DELIVERY","COMPLETED","REJECTED","CANCELLED"] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

const ORDER_NEXT: Record<OrderStatus, readonly OrderStatus[]> = {
  NEW: ["CONFIRMED", "REJECTED", "CANCELLED"],
  CONFIRMED: ["PREPARING", "CANCELLED"],
  PREPARING: ["READY_FOR_PICKUP", "OUT_FOR_DELIVERY", "CANCELLED"],
  READY_FOR_PICKUP: ["COMPLETED"],
  OUT_FOR_DELIVERY: ["COMPLETED"],
  COMPLETED: [], REJECTED: [], CANCELLED: [],
};
export const ORDER_TERMINAL: readonly OrderStatus[] = ["COMPLETED", "REJECTED", "CANCELLED"];
export const REASON_REQUIRED: readonly OrderStatus[] = ["REJECTED", "CANCELLED"];

export function nextOrderStatuses(from: OrderStatus, deliveryEnabled: boolean): OrderStatus[] {
  return ORDER_NEXT[from].filter((s) => deliveryEnabled || s !== "OUT_FOR_DELIVERY");
}
export function canMoveOrder(from: OrderStatus, to: OrderStatus, deliveryEnabled: boolean): boolean {
  return nextOrderStatuses(from, deliveryEnabled).includes(to);
}

export const CONCERN_STATUSES = ["OPEN", "IN_REVIEW", "RESPONDED", "RESOLVED"] as const;
export type ConcernStatus = (typeof CONCERN_STATUSES)[number];
const CONCERN_NEXT: Record<ConcernStatus, readonly ConcernStatus[]> = {
  OPEN: ["IN_REVIEW", "RESOLVED"], IN_REVIEW: ["RESPONDED", "RESOLVED"],
  RESPONDED: ["IN_REVIEW", "RESOLVED"], RESOLVED: [],
};
export function canMoveConcern(from: ConcernStatus, to: ConcernStatus): boolean {
  return CONCERN_NEXT[from].includes(to);
}
export function nextConcernStatuses(from: ConcernStatus): ConcernStatus[] { return [...CONCERN_NEXT[from]]; }
export const CONCERN_STATUS_LABELS: Record<ConcernStatus, string> = { OPEN: "Open", IN_REVIEW: "In Review", RESPONDED: "Responded", RESOLVED: "Resolved" };
export const CONCERN_KIND_LABELS = { FEEDBACK: "Feedback", CONCERN: "Concern" } as const;

export const MOVEMENT_TYPES = ["STOCK_IN","POS_SALE_OUT","ORDER_OUT","RESERVATION_RELEASED","ADJUSTMENT_IN","ADJUSTMENT_OUT","ORDER_RESERVED"] as const;
export type MovementType = (typeof MOVEMENT_TYPES)[number];
/** Effect on [physical, reserved] for a positive quantity q. */
export const MOVEMENT_EFFECT: Record<MovementType, { physical: 1 | 0 | -1; reserved: 1 | 0 | -1 }> = {
  STOCK_IN: { physical: 1, reserved: 0 },
  POS_SALE_OUT: { physical: -1, reserved: 0 },
  ORDER_OUT: { physical: -1, reserved: -1 },
  RESERVATION_RELEASED: { physical: 0, reserved: -1 },
  ADJUSTMENT_IN: { physical: 1, reserved: 0 },
  ADJUSTMENT_OUT: { physical: -1, reserved: 0 },
  // Added in 0003: placing an order reserves stock, so reserved stock can be traced from movements alone.
  ORDER_RESERVED: { physical: 0, reserved: 1 },
};
export const availableStock = (physical: number, reserved: number) => physical - reserved;

/** Plain-language status names, shared so the API messages and the UI say the same thing. */
export const ORDER_STATUS_LABELS: Record<OrderStatus, string> = {
  NEW: "New", CONFIRMED: "Confirmed", PREPARING: "Preparing", READY_FOR_PICKUP: "Ready for Pickup",
  OUT_FOR_DELIVERY: "Out for Delivery", COMPLETED: "Completed", REJECTED: "Rejected", CANCELLED: "Cancelled",
};

/** Customers may cancel only while the order is NEW (BFDC-TBD 08 #3). */
export const CUSTOMER_CANCELLABLE: readonly OrderStatus[] = ["NEW"];
export const isOrderActive = (s: OrderStatus) => !ORDER_TERMINAL.includes(s);

/**
 * Forward progress of an order. Used to decide when stock is deducted: an order is deducted the first time it
 * reaches a status at or beyond the `deduct_at` setting (BFDC-TBD 08 #2, default CONFIRMED). Ended states have no rank.
 */
export const ORDER_PROGRESS: Partial<Record<OrderStatus, number>> = {
  NEW: 0, CONFIRMED: 1, PREPARING: 2, READY_FOR_PICKUP: 3, OUT_FOR_DELIVERY: 3, COMPLETED: 4,
};
export const DEDUCT_AT_OPTIONS = ["CONFIRMED", "PREPARING", "COMPLETED"] as const;
export type DeductAt = (typeof DEDUCT_AT_OPTIONS)[number];
export function reachesDeduction(to: OrderStatus, deductAt: DeductAt): boolean {
  const r = ORDER_PROGRESS[to];
  return r !== undefined && r >= ORDER_PROGRESS[deductAt]!;
}

/** Route line for the customer timeline: the steps an order goes through when nothing goes wrong. */
export function orderRoute(fulfillment: "PICKUP" | "DELIVERY"): OrderStatus[] {
  return ["NEW", "CONFIRMED", "PREPARING", fulfillment === "DELIVERY" ? "OUT_FOR_DELIVERY" : "READY_FOR_PICKUP", "COMPLETED"];
}

export const MOVEMENT_LABELS: Record<MovementType, string> = {
  STOCK_IN: "Stock In", POS_SALE_OUT: "POS Sale", ORDER_OUT: "Order Out", RESERVATION_RELEASED: "Reservation Released",
  ADJUSTMENT_IN: "Adjustment In", ADJUSTMENT_OUT: "Adjustment Out", ORDER_RESERVED: "Order Reserved",
};
/** Stock level flag (07 §5.7 jar bar): OUT at zero available, LOW at or below the reorder level. */
export type StockLevel = "OK" | "LOW" | "OUT";
export function stockLevel(available: number, reorderLevel: number): StockLevel {
  if (available <= 0) return "OUT";
  return available <= reorderLevel ? "LOW" : "OK";
}
