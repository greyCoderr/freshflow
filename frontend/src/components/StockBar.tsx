/**
 * 07 §5.7 jar-level stock bar (markup from the UI refresh base.css: `.jar` with an `<i>` fill), plus a reorder-level
 * tick. Pine when fine, clay at or below the reorder level, berry with the word "Out" at zero. The numbers are
 * always shown in their own columns; the bar is decoration, the word carries the meaning.
 */
export function StockBar({ available, physical, reorderLevel }: { available: number; physical: number; reorderLevel: number }) {
  const level = available <= 0 ? "out" : available <= reorderLevel ? "low" : "ok";
  // Scale: the larger of on-hand stock and twice the reorder level, so the tick sits somewhere sensible.
  const max = Math.max(physical, reorderLevel * 2, 1);
  const pct = Math.max(0, Math.min(100, (available / max) * 100));
  const tick = Math.min(100, (reorderLevel / max) * 100);
  return (
    <span className={`jar-wrap ${level}`}>
      <span className={`jar ${level}`} aria-hidden="true">
        <i style={{ width: `${pct}%` }} />
        {reorderLevel > 0 && <span className="jar-tick" style={{ left: `${tick}%` }} />}
      </span>
      <span className="jar-text">{level === "out" ? "Out" : level === "low" ? "Low" : <span className="sr-only">In stock</span>}</span>
    </span>
  );
}
