import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { formatPeso, MAX_SALE_LINES, toCentavos } from "@freshflow/shared";
import { Printer, Search } from "lucide-react";
import { api, ApiError, post } from "../../lib/api";
import { formatDateTime } from "../../lib/format";
import { PageHead } from "../../components/PageHead";
import { ReceiptSlip } from "../../components/ReceiptSlip";
import { TallyStepper } from "../../components/TallyStepper";
import { Dialog } from "../../components/Dialog";

interface PosProduct { id: number; name: string; category: string; unit: string; priceCentavos: number; available: number }
interface Sale { reference: string; createdAt: string; totalCentavos: number; amountPaidCentavos: number; changeCentavos: number; paymentMethod: string; cashierName: string | null;
  items: { productId: number; productName: string; unit: string; unitPriceCentavos: number; quantity: number; subtotalCentavos: number }[] }
interface Problem { productId: number; name: string; requested: number; available: number; message: string }
interface Day { date: string; count: number; totalCentavos: number; sales: Sale[] }

/** Cash typed by the cashier, e.g. "500" or "500.50", as centavos; null while it is not a valid amount. */
function cashToCentavos(s: string): number | null {
  const t = s.replace(/[,₱\s]/g, "");
  if (!t) return null;
  try { return toCentavos(t); } catch { return null; }
}

/**
 * 07 §8 POS: two panes. Left: search (`/` focuses) and products with tally steppers. Right: the receipt slip,
 * cash received and change, "Complete sale" (confirmation step; Ctrl+Enter). Prices shown here are the
 * server's list prices; the server prices the sale again and refuses the whole sale if any line lacks stock.
 */
export function Pos() {
  const qc = useQueryClient();
  const products = useQuery({ queryKey: ["pos-products"], queryFn: () => api<PosProduct[]>("/pos/products"), refetchInterval: 30_000 });
  const [cart, setCart] = useState<Map<number, number>>(new Map());
  const [term, setTerm] = useState("");
  const [cash, setCash] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [problems, setProblems] = useState<Problem[]>([]);
  const [error, setError] = useState("");
  const [done, setDone] = useState<Sale | null>(null);
  const [operationKey, setOperationKey] = useState(() => crypto.randomUUID());
  const searchRef = useRef<HTMLInputElement>(null);
  const cashRef = useRef<HTMLInputElement>(null);

  const byId = useMemo(() => new Map((products.data ?? []).map((p) => [p.id, p])), [products.data]);
  const lines = [...cart].map(([id, quantity]) => ({ p: byId.get(id), id, quantity })).filter((l) => l.p);
  const total = lines.reduce((n, l) => n + l.p!.priceCentavos * l.quantity, 0);
  const paid = cashToCentavos(cash);
  const change = paid != null ? paid - total : null;
  const canComplete = lines.length > 0 && paid != null && paid >= total;
  const shown = (products.data ?? []).filter((p) => !term || p.name.toLowerCase().includes(term.toLowerCase()) || p.category.toLowerCase().includes(term.toLowerCase()));

  const sale = useMutation({
    mutationFn: () => post<{ sale: Sale; replayed: boolean }>("/pos/sales", { operationKey, amountPaidCentavos: paid, items: lines.map((l) => ({ productId: l.id, quantity: l.quantity })) }),
    onSuccess: (r) => {
      setConfirming(false); setDone(r.sale); setCart(new Map()); setCash(""); setProblems([]); setError("");
      setOperationKey(crypto.randomUUID()); // the next sale gets a new key
      void qc.invalidateQueries({ queryKey: ["pos-products"] }); void qc.invalidateQueries({ queryKey: ["pos-day"] }); void qc.invalidateQueries({ queryKey: ["inventory"] });
    },
    onError: (e) => {
      setConfirming(false);
      // Nothing was sold. Keep the same key: if the sale did go through and only the answer was lost, retrying returns it.
      if (e instanceof ApiError && e.code === "stock_changed") { setProblems((e.body.problems as Problem[]) ?? []); void products.refetch(); }
      setError(e instanceof ApiError && e.status !== 0 ? e.message : "Could not reach FreshFlow. Nothing changed on this screen. Check the connection and press Complete sale again; it will not charge twice.");
    },
  });

  // Keyboard: "/" focuses search (when not typing), Ctrl+Enter opens the confirmation step.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement;
      if (e.key === "/" && !typing && !confirming) { e.preventDefault(); searchRef.current?.focus(); }
      if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !sale.isPending) {
        e.preventDefault();
        // First Ctrl+Enter opens the confirmation step; Ctrl+Enter again (inside it) completes the sale.
        if (confirming) { if (canComplete) sale.mutate(); }
        else if (canComplete) setConfirming(true); else if (lines.length) cashRef.current?.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  });

  const setQty = (id: number, q: number) => {
    setDone(null); setError(""); setProblems((ps) => ps.filter((p) => p.productId !== id));
    setCart((c) => { const n = new Map(c); if (q <= 0) n.delete(id); else n.set(id, q); return n; });
  };
  const add = (p: PosProduct) => {
    if (cart.size >= MAX_SALE_LINES && !cart.has(p.id)) return;
    setQty(p.id, Math.min((cart.get(p.id) ?? 0) + 1, p.available));
  };
  const problemFor = (id: number) => problems.find((x) => x.productId === id);

  return (
    <div className="pos">
      <PageHead title="Point of Sale" />
      <div className="pos-grid">
        <section className="pos-left" aria-labelledby="pos-products-h">
          <h2 id="pos-products-h" className="sr-only">Products</h2>
          <div className="pos-search">
            <Search size={18} aria-hidden="true" />
            <label htmlFor="pos-search" className="sr-only">Search products</label>
            <input ref={searchRef} id="pos-search" type="search" value={term} placeholder="Search products  ( / )" autoComplete="off"
              onChange={(e) => setTerm(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter" && shown.length === 1 && shown[0]!.available > 0) { e.preventDefault(); add(shown[0]!); setTerm(""); } }} />
          </div>
          {products.isPending && <p role="status">Loading products…</p>}
          {products.isError && <div role="alert" className="notice danger"><p>{products.error.message}</p><button className="btn ghost small" onClick={() => products.refetch()}>Try again</button></div>}
          {products.data && shown.length === 0 && <p className="quiet">{term ? `No product matches “${term}”.` : "No products are on sale."}</p>}
          <ul className="pos-list">
            {shown.map((p) => {
              const inSale = cart.get(p.id) ?? 0;
              return (
                <li key={p.id} className={`pos-item${p.available <= 0 ? " is-out" : ""}${inSale ? " in-sale" : ""}`}>
                  <div className="pos-item-text">
                    <p className="pos-item-name">{p.name}</p>
                    <p className="pos-item-meta"><span>{p.unit}</span> · <span className={p.available <= 0 ? "out-word" : ""}>{p.available <= 0 ? "Out of stock" : `${p.available} available`}</span></p>
                  </div>
                  <p className="pos-item-price mono">{formatPeso(p.priceCentavos)}</p>
                  <div className="pos-item-act">
                    {inSale > 0
                      ? <TallyStepper label={p.name} value={inSale} max={Math.max(p.available, inSale)} onChange={(n) => setQty(p.id, n)} disabled={sale.isPending} limitText={`All ${p.available} added.`} />
                      : <button type="button" className="btn small" disabled={p.available <= 0 || sale.isPending} onClick={() => add(p)}>Add<span className="sr-only"> {p.name}</span></button>}
                  </div>
                </li>
              );
            })}
          </ul>
        </section>

        <section className="pos-right" aria-labelledby="pos-sale-h">
          <h2 id="pos-sale-h" className="sr-only">Current sale</h2>
          {done && (
            <div className="pos-done" role="status">
              <p className="pos-done-title">Sale complete</p>
              <p className="pos-done-ref mono" aria-label={`Reference ${done.reference.split("").join(" ")}`}>{done.reference}</p>
              <p>Change to give: <strong className="mono">{formatPeso(done.changeCentavos)}</strong></p>
              <div className="row-actions">
                <button type="button" className="btn" onClick={() => window.print()}><Printer size={18} aria-hidden="true" /> Print summary</button>
                <button type="button" className="btn ghost" onClick={() => { setDone(null); searchRef.current?.focus(); }}>New sale</button>
              </div>
            </div>
          )}
          {error && <p className="notice danger" role="alert">{error}</p>}
          <ReceiptSlip title={done && lines.length === 0 ? "Last sale" : "Sale"} className="pos-slip"
            meta={done && lines.length === 0 ? <span>{done.reference} · {formatDateTime(done.createdAt)}{done.cashierName ? ` · ${done.cashierName}` : ""} · Cash</span> : <span>{lines.length ? `${lines.reduce((n, l) => n + l.quantity, 0)} items · cash` : "No items yet. Add products on the left."}</span>}
            lines={done && lines.length === 0
              ? done.items.map((i) => ({ key: i.productId, label: i.productName, detail: ` × ${i.quantity} @ ${formatPeso(i.unitPriceCentavos)}`, amountCentavos: i.subtotalCentavos }))
              : lines.map((l) => ({ key: l.id, label: l.p!.name, detail: ` × ${l.quantity} @ ${formatPeso(l.p!.priceCentavos)}${problemFor(l.id) ? ` · ${problemFor(l.id)!.message}` : ""}`, amountCentavos: l.p!.priceCentavos * l.quantity }))}
            totalCentavos={done && lines.length === 0 ? done.totalCentavos : total}>
            {done && lines.length === 0 ? (
              <dl className="pos-cash-lines mono">
                <div className="leader"><dt>Cash</dt><dd>{formatPeso(done.amountPaidCentavos)}</dd></div>
                <div className="leader"><dt>Change</dt><dd>{formatPeso(done.changeCentavos)}</dd></div>
              </dl>
            ) : (
              <>
                {problems.length > 0 && (
                  <div className="notice attention" role="alert">
                    <p>Stock changed. Nothing was sold. Fix these lines, then complete the sale again:</p>
                    <ul>{problems.map((p) => <li key={p.productId}>{p.name}: {p.message}</li>)}</ul>
                  </div>
                )}
                <div className="field pos-cash">
                  <label htmlFor="pos-cash">Cash received (₱)</label>
                  <input ref={cashRef} id="pos-cash" inputMode="decimal" autoComplete="off" value={cash} onChange={(e) => { setCash(e.target.value); setError(""); }}
                    aria-describedby="pos-change" aria-invalid={cash && (paid == null || (change ?? 0) < 0) ? true : undefined} disabled={sale.isPending} />
                  <div className="pos-quick">
                    {[total, Math.ceil(total / 10000) * 10000, Math.ceil(total / 50000) * 50000, Math.ceil(total / 100000) * 100000]
                      .filter((v, i, a) => v > 0 && a.indexOf(v) === i).slice(0, 4)
                      .map((v) => <button key={v} type="button" className="btn ghost small" onClick={() => setCash((v / 100).toFixed(2))}>{v === total ? "Exact" : formatPeso(v)}</button>)}
                  </div>
                </div>
                <p id="pos-change" className={`pos-change${change != null && change < 0 ? " short" : ""}${paid == null ? " waiting" : ""}`} aria-live="polite">
                  {paid == null ? (cash ? "Enter an amount like 500 or 500.50" : "Change appears here") : change! < 0 ? <>Short by <span className="mono">{formatPeso(-change!)}</span></> : <>Change <span className="mono">{formatPeso(change!)}</span></>}
                </p>
                <button type="button" className="btn block big" disabled={!canComplete || sale.isPending} aria-busy={sale.isPending || undefined}
                  aria-keyshortcuts="Control+Enter" onClick={() => setConfirming(true)}>
                  {sale.isPending ? "Completing…" : "Complete sale"}
                </button>
                <p className="hint center">Ctrl+Enter · / to search</p>
                {lines.length > 0 && !sale.isPending && <button type="button" className="linklike" onClick={() => { setCart(new Map()); setCash(""); setProblems([]); setError(""); }}>Clear sale</button>}
              </>
            )}
          </ReceiptSlip>
        </section>
      </div>

      <Dialog open={confirming} title="Complete this sale?" submitLabel={`Complete sale · ${formatPeso(total)}`} busy={sale.isPending}
        onClose={() => setConfirming(false)} onSubmit={() => sale.mutate()} labelId="pos-confirm">
        <dl className="pos-confirm mono">
          <div className="leader"><dt>Total</dt><dd>{formatPeso(total)}</dd></div>
          <div className="leader"><dt>Cash received</dt><dd>{formatPeso(paid ?? 0)}</dd></div>
          <div className="leader big"><dt>Change</dt><dd>{formatPeso(Math.max(0, change ?? 0))}</dd></div>
        </dl>
        <p className="hint">Cash only. Stock is taken off when you confirm. Ctrl+Enter again confirms.</p>
      </Dialog>

      <TodaySales />
      {done && <PrintSummary sale={done} />}
    </div>
  );
}

function TodaySales() {
  const [open, setOpen] = useState(false);
  const q = useQuery({ queryKey: ["pos-day"], queryFn: () => api<Day>("/pos/sales"), enabled: open });
  return (
    <section className="ruled-section no-print" aria-labelledby="today-h">
      <div className="section-head">
        <h2 id="today-h">Today’s sales</h2>
        <button type="button" className="btn ghost small" aria-expanded={open} aria-controls="today-list" onClick={() => setOpen((v) => !v)}>{open ? "Hide" : "Show"}</button>
      </div>
      {open && (
        <div id="today-list">
          {q.isPending && <p role="status">Loading…</p>}
          {q.isError && <p role="alert" className="notice danger">{q.error.message}</p>}
          {q.data && q.data.count === 0 && <p className="quiet">No sales yet today.</p>}
          {q.data && q.data.count > 0 && (
            <>
              <p><span className="mono">{q.data.count}</span> {q.data.count === 1 ? "sale" : "sales"} · total <strong className="mono">{formatPeso(q.data.totalCentavos)}</strong></p>
              <div className="table-scroll"><table className="ledger compact">
                <thead><tr><th scope="col">Reference</th><th scope="col">Time</th><th scope="col">Items</th><th scope="col">Cashier</th><th scope="col" className="num">Total</th></tr></thead>
                <tbody>{q.data.sales.map((s) => (
                  <tr key={s.reference}><th scope="row" className="mono">{s.reference}</th><td className="mono nowrap">{formatDateTime(s.createdAt)}</td>
                    <td>{s.items.map((i) => `${i.productName} × ${i.quantity}`).join(", ")}</td><td>{s.cashierName ?? ""}</td><td className="num mono">{formatPeso(s.totalCentavos)}</td></tr>
                ))}</tbody>
              </table></div>
            </>
          )}
        </div>
      )}
    </section>
  );
}

/** Only visible when printing (print stylesheet): a plain sale summary for the customer. */
function PrintSummary({ sale }: { sale: Sale }) {
  return (
    <div className="print-only print-summary" aria-hidden="true">
      <p className="ps-org">Bicol Federation of Dairy Cooperative</p>
      <p className="ps-title">Sale summary</p>
      <p className="mono">{sale.reference}<br />{formatDateTime(sale.createdAt)}{sale.cashierName ? ` · ${sale.cashierName}` : ""}</p>
      <table>
        <tbody>
          {sale.items.map((i) => <tr key={i.productId}><td>{i.productName} × {i.quantity}<br /><small>@ {formatPeso(i.unitPriceCentavos)}</small></td><td className="r mono">{formatPeso(i.subtotalCentavos)}</td></tr>)}
        </tbody>
        <tfoot>
          <tr><th>Total</th><td className="r mono">{formatPeso(sale.totalCentavos)}</td></tr>
          <tr><td>Cash</td><td className="r mono">{formatPeso(sale.amountPaidCentavos)}</td></tr>
          <tr><td>Change</td><td className="r mono">{formatPeso(sale.changeCentavos)}</td></tr>
        </tfoot>
      </table>
      <p className="ps-foot">This is a sale summary, not an official receipt.</p>{/* BFDC-TBD (08 #5): receipt rules */}
    </div>
  );
}
