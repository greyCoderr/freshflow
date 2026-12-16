import { useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { api } from "../../lib/api";
import { formatDateTime } from "../../lib/format";
import { PageHead } from "../../components/PageHead";

interface Entry { id: number; at: string; actorId: number | null; actorName: string | null; action: string; targetType: string; targetId: string; summary: string | null }
const KEYS = ["actorId", "action", "targetType", "targetId", "from", "to"] as const;

/** Read-only audit log: who did what, to which record, when. Filters live in the URL so a view can be shared. */
export function AuditLog() {
  const [params, setParams] = useSearchParams();
  const f = Object.fromEntries(KEYS.map((k) => [k, params.get(k) ?? ""])) as Record<(typeof KEYS)[number], string>;
  const [targetId, setTargetId] = useState(f.targetId);
  const facets = useQuery({ queryKey: ["audit-facets"], queryFn: () => api<{ actions: string[]; targetTypes: string[]; actors: { id: number; name: string }[] }>("/audit/facets") });
  const base = new URLSearchParams(Object.entries(f).filter(([, v]) => v));
  const log = useInfiniteQuery({
    queryKey: ["audit", base.toString()], initialPageParam: null as number | null,
    queryFn: ({ pageParam }) => { const p = new URLSearchParams(base); if (pageParam) p.set("before", String(pageParam)); return api<{ entries: Entry[]; nextBefore: number | null }>(`/audit?${p}`); },
    getNextPageParam: (last) => last.nextBefore,
  });
  const set = (k: string, v: string) => setParams((p) => { const n = new URLSearchParams(p); if (v) n.set(k, v); else n.delete(k); return n; }, { replace: true });
  const rows = log.data?.pages.flatMap((p) => p.entries) ?? [];
  const filtered = KEYS.some((k) => f[k]);

  return (
    <>
      <PageHead title="Audit Log" />
      <form className="audit-filters" role="search" onSubmit={(e) => { e.preventDefault(); set("targetId", targetId.trim()); }}>
        <div className="field"><label htmlFor="a-actor">Who</label>
          <select id="a-actor" value={f.actorId} onChange={(e) => set("actorId", e.target.value)}>
            <option value="">Anyone</option>{facets.data?.actors.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select></div>
        <div className="field"><label htmlFor="a-action">Action</label>
          <select id="a-action" value={f.action} onChange={(e) => set("action", e.target.value)}>
            <option value="">Any action</option>{facets.data?.actions.map((a) => <option key={a}>{a}</option>)}
          </select></div>
        <div className="field"><label htmlFor="a-type">Record type</label>
          <select id="a-type" value={f.targetType} onChange={(e) => set("targetType", e.target.value)}>
            <option value="">Any type</option>{facets.data?.targetTypes.map((t) => <option key={t}>{t}</option>)}
          </select></div>
        <div className="field"><label htmlFor="a-id">Record ID</label>
          <input id="a-id" value={targetId} onChange={(e) => setTargetId(e.target.value)} onBlur={() => set("targetId", targetId.trim())} inputMode="numeric" /></div>
        <div className="field"><label htmlFor="a-from">From</label><input id="a-from" type="date" value={f.from} onChange={(e) => set("from", e.target.value)} /></div>
        <div className="field"><label htmlFor="a-to">To</label><input id="a-to" type="date" value={f.to} min={f.from || undefined} onChange={(e) => set("to", e.target.value)} /></div>
        {filtered && <button type="button" className="btn ghost" onClick={() => { setTargetId(""); setParams(new URLSearchParams()); }}>Clear filters</button>}
      </form>
      {log.isPending && <p role="status">Loading the audit log…</p>}
      {log.isError && <div role="alert" className="notice danger"><p>{log.error.message}</p><button className="btn ghost small" onClick={() => log.refetch()}>Try again</button></div>}
      {log.isSuccess && rows.length === 0 && <div className="empty-ledger"><p>{filtered ? "No entries match these filters." : "Nothing has been logged yet."}</p></div>}
      {rows.length > 0 && (
        <div className="table-scroll">
          <table className="ledger">
            <caption className="sr-only">Audit entries, newest first</caption>
            <thead><tr><th scope="col">When</th><th scope="col">Who</th><th scope="col">Action</th><th scope="col">Record</th><th scope="col">Details</th></tr></thead>
            <tbody>
              {rows.map((e) => (
                <tr key={e.id}>
                  <td className="mono nowrap">{formatDateTime(e.at)}</td>
                  <td>{e.actorName ?? "Removed account"}</td>
                  <td className="mono">{e.action}</td>
                  <td className="nowrap">{e.targetType} <span className="mono quiet">#{e.targetId}</span></td>
                  <td className="audit-summary">{e.summary ?? ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="quiet table-foot">{rows.length} {rows.length === 1 ? "entry" : "entries"} shown</p>
        </div>
      )}
      {log.hasNextPage && <button className="btn ghost" disabled={log.isFetchingNextPage} onClick={() => log.fetchNextPage()}>{log.isFetchingNextPage ? "Loading…" : "Show older entries"}</button>}
    </>
  );
}
