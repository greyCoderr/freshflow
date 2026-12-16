// Philippine calendar days (Asia/Manila, UTC+8, no daylight saving) as UTC instants for database ranges.
export const phDayStart = (d: string) => new Date(`${d}T00:00:00+08:00`);
export const phDayEnd = (d: string) => new Date(phDayStart(d).getTime() + 86_400_000); // exclusive
export const phDateOf = (t: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila" }).format(t);
export const phTodayStr = () => phDateOf(new Date());
/** Inclusive day range -> { gte, lt }. */
export const phRange = (from: string, to: string) => ({ gte: phDayStart(from), lt: phDayEnd(to) });
