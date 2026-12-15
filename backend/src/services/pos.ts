import { randomInt } from "node:crypto";
import { availableStock, formatPeso, type PosSaleInput } from "@freshflow/shared";
import type { Prisma } from "../generated/prisma/index.js";
import { prisma } from "../db.js";
import { HttpError } from "../lib/http.js";
import { applyMovement, lockBalances } from "../lib/stock.js";
import { manilaYYMMDD } from "../lib/order-no.js";
import { isUniqueViolation, STOCK_TX, withTxRetry } from "../lib/tx.js";

const ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
/** e.g. POS-261216-K7Q4M (Manila date + 5 unambiguous characters), like order numbers. */
export function newSaleReference(d = new Date()) {
  let code = "";
  for (let i = 0; i < 5; i++) code += ALPHABET[randomInt(ALPHABET.length)];
  return `POS-${manilaYYMMDD(d)}-${code}`;
}

const saleInclude = { items: { orderBy: { id: "asc" } } } as const satisfies Prisma.SaleInclude;
type SaleRow = Prisma.SaleGetPayload<{ include: typeof saleInclude }>;
export interface SaleView {
  reference: string; createdAt: string; totalCentavos: number; amountPaidCentavos: number; changeCentavos: number; paymentMethod: string;
  cashierName: string | null;
  items: { productId: number; productName: string; unit: string; unitPriceCentavos: number; quantity: number; subtotalCentavos: number }[];
}
async function toView(db: Prisma.TransactionClient | typeof prisma, s: SaleRow): Promise<SaleView> {
  const cashier = await db.user.findUnique({ where: { id: s.cashierId }, select: { fullName: true } });
  return {
    reference: s.reference, createdAt: s.createdAt.toISOString(), totalCentavos: s.totalCentavos, amountPaidCentavos: s.amountPaidCentavos,
    changeCentavos: s.changeCentavos, paymentMethod: s.paymentMethod, cashierName: cashier?.fullName ?? null,
    items: s.items.map((i) => ({ productId: i.productId, productName: i.productName, unit: i.unit, unitPriceCentavos: i.unitPriceCentavos, quantity: i.quantity, subtotalCentavos: i.subtotalCentavos })),
  };
}

export async function posProducts() {
  const rows = await prisma.product.findMany({ where: { isActive: true }, include: { balance: true }, orderBy: { name: "asc" } });
  return rows.map((p) => ({
    id: p.id, name: p.name, category: p.category, unit: p.unit, priceCentavos: p.priceCentavos,
    // Stock reserved for customer orders is not for the counter.
    available: Math.max(0, availableStock(p.balance?.physicalStock ?? 0, p.balance?.reservedStock ?? 0)),
  }));
}

const keyConflict = () => new HttpError(409, "This sale was already used on another account. Start a new sale.", "operation_key_conflict");
async function priorByKey(db: Prisma.TransactionClient | typeof prisma, key: string, cashierId: number) {
  const s = await db.sale.findUnique({ where: { operationKey: key }, include: saleInclude });
  if (!s) return null;
  if (s.cashierId !== cashierId) throw keyConflict();
  return { sale: await toView(db, s), replayed: true };
}

export interface SaleProblem { productId: number; name: string; requested: number; available: number; message: string }

/**
 * Completes a counter sale. ONE transaction:
 *   1. idempotency (Sale.operationKey unique): same key -> the first sale, nothing changes
 *   2. lock InventoryBalance rows FOR UPDATE in ascending product id, re-check every line on the locked numbers;
 *      if ANY line lacks stock (or the product is no longer sold), refuse the WHOLE sale and change nothing
 *   3. price every line on the server, total, refuse underpayment, compute change (cash only, BFDC-TBD 08 #5)
 *   4. write Sale + SaleItems (name/unit/price snapshots) + POS_SALE_OUT movements (physical -q)
 */
export async function completeSale(cashier: { id: number }, input: PosSaleInput): Promise<{ sale: SaleView; replayed: boolean }> {
  const early = await priorByKey(prisma, input.operationKey, cashier.id);
  if (early) return early;

  // Same product twice in one request: add the quantities, one line per product.
  const qty = new Map<number, number>();
  for (const i of input.items) qty.set(i.productId, (qty.get(i.productId) ?? 0) + i.quantity);
  const ids = [...qty.keys()].sort((a, b) => a - b);

  for (let attempt = 1; ; attempt++) {
    try {
      return await withTxRetry(() => prisma.$transaction(async (tx) => {
        const balances = await lockBalances(tx, ids);
        const prior = await priorByKey(tx, input.operationKey, cashier.id);
        if (prior) return prior;

        const products = new Map((await tx.product.findMany({ where: { id: { in: ids } } })).map((p) => [p.id, p]));
        const problems: SaleProblem[] = [];
        for (const id of ids) {
          const p = products.get(id), want = qty.get(id)!;
          const available = Math.max(0, balances.get(id)?.available ?? 0);
          if (!p || !p.isActive) problems.push({ productId: id, name: p?.name ?? `Product ${id}`, requested: want, available: 0, message: "No longer sold. Remove it." });
          else if (want > available) problems.push({ productId: id, name: p.name, requested: want, available, message: available <= 0 ? "Out of stock. Remove it." : `Only ${available} left. Lower the quantity.` });
        }
        if (problems.length) {
          throw new HttpError(409, "Not enough stock for this sale. Nothing was sold. Fix the marked lines and complete the sale again.", "stock_changed", undefined, { problems });
        }

        const lines = ids.map((id) => {
          const p = products.get(id)!, q = qty.get(id)!;
          return { productId: id, productName: p.name, unit: p.unit, unitPriceCentavos: p.priceCentavos, quantity: q, subtotalCentavos: p.priceCentavos * q };
        });
        const totalCentavos = lines.reduce((n, l) => n + l.subtotalCentavos, 0);
        if (input.amountPaidCentavos < totalCentavos) {
          throw new HttpError(400, `Cash received is short by ${formatPeso(totalCentavos - input.amountPaidCentavos)}. The total is ${formatPeso(totalCentavos)}.`, "underpaid",
            { amountPaidCentavos: [`At least ${formatPeso(totalCentavos)}`] }, { totalCentavos });
        }
        const reference = newSaleReference();
        const sale = await tx.sale.create({
          data: {
            reference, operationKey: input.operationKey, totalCentavos, amountPaidCentavos: input.amountPaidCentavos,
            changeCentavos: input.amountPaidCentavos - totalCentavos, paymentMethod: "CASH", cashierId: cashier.id,
            items: { create: lines },
          },
          include: saleInclude,
        });
        for (const l of lines) {
          await applyMovement(tx, { productId: l.productId, type: "POS_SALE_OUT", quantity: l.quantity, reference, reason: "Counter sale", actorId: cashier.id });
        }
        return { sale: await toView(tx, sale), replayed: false };
      }, STOCK_TX));
    } catch (e) {
      if (!isUniqueViolation(e)) throw e;
      // Same key committed by a parallel request (return it), or a reference collision (try again).
      const prior = await priorByKey(prisma, input.operationKey, cashier.id);
      if (prior) return prior;
      if (attempt >= 3) throw e;
    }
  }
}

/** Sales of one Philippine calendar day (YYYY-MM-DD), newest first, with the day's totals. */
export async function salesOfDay(day: string) {
  const start = new Date(`${day}T00:00:00+08:00`);
  const end = new Date(start.getTime() + 86_400_000);
  const rows = await prisma.sale.findMany({ where: { createdAt: { gte: start, lt: end } }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], include: saleInclude });
  const sales = await Promise.all(rows.map((s) => toView(prisma, s)));
  return { date: day, count: sales.length, totalCentavos: sales.reduce((n, s) => n + s.totalCentavos, 0), sales };
}

export async function findSale(reference: string) {
  const s = await prisma.sale.findUnique({ where: { reference }, include: saleInclude });
  return s ? toView(prisma, s) : null;
}
