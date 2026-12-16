import type { Prisma } from "../generated/prisma/index.js";
import { prisma } from "../db.js";
import { isUniqueViolation } from "./tx.js";

/**
 * Next number of a named running sequence, inside the caller's transaction.
 * The row is created (if missing) OUTSIDE the transaction first: an insert inside it would take a shared lock that
 * deadlocks with the FOR UPDATE under load (same lesson as InventoryBalance in 0006).
 */
export async function ensureSequence(key: string) {
  try { await prisma.numberSequence.upsert({ where: { key }, update: {}, create: { key, value: 0 } }); }
  catch (e) { if (!isUniqueViolation(e)) throw e; } // two first registrations of the year at once: the row exists now
}
export async function nextInSequence(tx: Prisma.TransactionClient, key: string): Promise<number> {
  const rows = await tx.$queryRaw<{ value: number }[]>`SELECT \`value\` FROM \`NumberSequence\` WHERE \`key\` = ${key} FOR UPDATE`;
  if (!rows[0]) throw new Error(`sequence ${key} missing (call ensureSequence first)`);
  const next = Number(rows[0].value) + 1;
  await tx.numberSequence.update({ where: { key }, data: { value: next } });
  return next;
}
/** "M-2026-0001": prefix, year (Philippine time), 4+ digit running number per year. */
export function formatNumber(prefix: string, year: number, n: number) { return `${prefix}-${year}-${String(n).padStart(4, "0")}`; }
export const phYear = (d = new Date()) => Number(new Intl.DateTimeFormat("en-CA", { year: "numeric", timeZone: "Asia/Manila" }).format(d));
export const phToday = (d = new Date()) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila" }).format(d); // YYYY-MM-DD
