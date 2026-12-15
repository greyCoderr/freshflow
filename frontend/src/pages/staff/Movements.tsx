import { useSearchParams } from "react-router-dom";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { MOVEMENT_LABELS, type MovementType } from "@freshflow/shared";
import { api } from "../../lib/api";
import { formatDateTime } from "../../lib/format";
import { PageHead } from "../../components/PageHead";

interface MoveRow { id: number; createdAt: string; type: MovementType; productId: number; productName: string; unit: string; quantity: number; physicalDelta: number; reservedDelta: number; reference: string; reason: string | null; actorName: string | null; actorRole: string | null }
interface Page { total: number; page: number; pageSize: number; rows: MoveRow[] }
interface Options { products: { id: number; name: string }[]; actors: { id: number; fullName: string }[]; types: MovementType[] }
const FILTERS = ["from", "to", "productId", "type", "reference", "actorId"] as const;
const signed = (n: number) => (n > 0 ? `+${n}` : n < 0 ? `−${Math.abs(n)}` : "0");

/** 07 §8 Stock Movements: read-only ledger with a filter bar. Signed quantities show the effect on stock. */
export function Movements() {
  const [params, setParams] = useSearchParams();
  const page = Number(params.get("page")) || 1;
  const qs = new URLSearchParams();
  for (const k of FILTERS) { const v = params.get(k); if (v) qs.set(k, v); }
  qs.set("page", String(page)); qs.set("pageSize", "50");
  const opts = useQuery({ queryKey: ["movement-options"], queryFn: () => api<Options>("/movements/options"), staleTime: 60_000 });
  const q = useQuery({ queryKey: ["movements", qs.toString()], queryFn: () => api<Page>(`/movements?${qs}`), placeholderData: keepPreviousData });
  const active = FILTERS.some((k) => params.get(k));
  const pages = q.data ? Math.max(1, Math.ceil(q.data.total / q.data.pageSize)) : 1;

  function apply(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const n = new URLSearchParams();
    for (const k of FILTERS) { const v = String(f.get(k) ?? "").trim(); if (v) n.set(k, v); }
    setParams(n);
  }
  const goto = (p: number) => setParams((x) => { const n = new URLSearchParams(x); n.set("page", String(p)); return n; });

  return (
    <>
      <PageHead title="Stock Movements" />
      <form className="filter-bar" onSubmit={apply} key={params.toString()} aria-label="Filter movements">
        <div className="field"><label htmlFor="mf-from">From</label><input id="mf-from" name="from" type="date" defaultValue={params.get("from") ?? ""} /></div>
        <div className="field"><label htmlFor="mf-to">To</label><input id="mf-to" name="to" type="date" defaultValue={params.get("to") ?? ""} /></div>
        <div className="field"><label htmlFor="mf-p">Product</label>
          <select id="mf-p" name="productId" defaultValue={params.get("productId") ?? ""}><option value="">All products</option>{opts.data?.products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></div>
        <div className="field"><label htmlFor="mf-t">Type</label>
          <select id="mf-t" name="type" defaultValue={params.get("type") ?? ""}><option value="">All types</option>{(opts.data?.types ?? []).map((t) => <option key={t} value={t}>{MOVEMENT_LABELS[t]}</option>)}</select></div>
        <div className="field"><label htmlFor="mf-r">Reference</label><input id="mf-r" name="reference" defaultValue={params.get("reference") ?? ""} placeholder="FF-, POS-, DR-…" /></div>
        <div className="field"><label htmlFor="mf-a">Staff</label>
          <select id="mf-a" name="actorId" defaultValue={params.get("actorId") ?? ""}><option value="">Anyone</option>{opts.data?.actors.map((a) => <option key={a.id} value={a.id}>{a.fullName}</option>)}</select></div>
        <div className="filter-actions"><button className="btn">Apply</button>{active && <button type="button" className="btn ghost" onClick={() => setParams(new URLSearchParams())}>Clear</button>}</div>
      </form>

      {q.isPending && <p role="status">Loading movements…</p>}
      {q.isError && <div role="alert" className="notice danger"><p>{q.error.message}</p><button className="btn ghost small" onClick={() => q.refetch()}>Try again</button></div>}
      {q.data && q.data.rows.length === 0 && <div className="empty-ledger"><p>{active ? "No movements match these filters." : "No stock movements yet."}</p></div>}
      {q.data && q.data.rows.length > 0 && (
        <>
          <p className="quiet small-print" aria-live="polite">{q.data.total} {q.data.total === 1 ? "movement" : "movements"}, newest first. Read-only: corrections are new Adjust entries.</p>
          <div className="table-scroll" aria-busy={q.isFetching || undefined}>
            <table className="ledger">
              <thead><tr><th scope="col">When</th><th scope="col">Type</th><th scope="col">Product</th><th scope="col" className="num">On hand</th><th scope="col" className="num">Reserved</th><th scope="col">Reference</th><th scope="col">Reason</th><th scope="col">By</th></tr></thead>
              <tbody>
                {q.data.rows.map((m) => (
                  <tr key={m.id}>
                    <td className="mono nowrap">{formatDateTime(m.createdAt)}</td>
                    <td className="nowrap">{MOVEMENT_LABELS[m.type]}</td>
                    <th scope="row">{m.productName}</th>
                    <td className={`num mono delta${m.physicalDelta < 0 ? " neg" : m.physicalDelta > 0 ? " pos" : " zero"}`}>{signed(m.physicalDelta)}</td>
                    <td className={`num mono delta${m.reservedDelta === 0 ? " zero" : ""}`}>{signed(m.reservedDelta)}</td>
                    <td className="mono nowrap">{m.reference}</td>
                    <td className="reason-cell">{m.reason}</td>
                    <td>{m.actorName ?? "System"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {pages > 1 && (
            <nav className="pager" aria-label="Pages">
              <button className="btn ghost small" disabled={page <= 1} onClick={() => goto(page - 1)}>Newer</button>
              <span className="mono">Page {page} of {pages}</span>
              <button className="btn ghost small" disabled={page >= pages} onClick={() => goto(page + 1)}>Older</button>
            </nav>
          )}
        </>
      )}
    </>
  );
}
