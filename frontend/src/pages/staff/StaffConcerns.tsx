import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CONCERN_KIND_LABELS, CONCERN_STATUS_LABELS, formatPeso, ORDER_STATUS_LABELS, type ConcernStatus, type OrderStatus } from "@freshflow/shared";
import { X } from "lucide-react";
import { api, ApiError, post } from "../../lib/api";
import { formatDateTime } from "../../lib/format";
import { PageHead } from "../../components/PageHead";
import { StatusMark } from "../../components/StatusMark";
import { TextArea } from "../../components/Dialog";

interface Row { id: number; ref: string; kind: "FEEDBACK" | "CONCERN"; subject: string; status: ConcernStatus; customerName: string; orderNo: string | null; responses: number; createdAt: string; updatedAt: string }
interface ListRes { concerns: Row[]; counts: Partial<Record<ConcernStatus, number>> }
interface Detail {
  id: number; ref: string; kind: "FEEDBACK" | "CONCERN"; subject: string; message: string; status: ConcernStatus; createdAt: string;
  customer: { name: string; email: string; contactNumber: string }; order: { orderNo: string; status: OrderStatus; totalCentavos: number } | null;
  thread: { id: number; fromCustomer: boolean; author: string; authorRole: string; message: string; at: string }[];
  history: { fromStatus: ConcernStatus | null; toStatus: ConcernStatus; note: string | null; actorName: string | null; actorRole: string | null; at: string }[];
  allowedNext: ("IN_REVIEW" | "RESOLVED")[]; canRespond: boolean;
}
const VIEWS = [["active", "Active"], ["OPEN", "Open"], ["IN_REVIEW", "In Review"], ["RESPONDED", "Responded"], ["RESOLVED", "Resolved"], ["all", "All"]] as const;

/** Concerns: split view like Orders. Open first; a row opens the thread with Respond, In Review and Resolve. */
export function StaffConcerns() {
  const [params, setParams] = useSearchParams();
  const view = params.get("view") ?? "active";
  const qText = params.get("q") ?? "";
  const selected = Number(params.get("id")) || null;
  const [search, setSearch] = useState(qText);
  const query = new URLSearchParams();
  if (view in CONCERN_STATUS_LABELS) query.set("status", view); else query.set("view", view === "all" ? "all" : "active");
  if (qText) query.set("q", qText);
  const list = useQuery({ queryKey: ["staff-concerns", view, qText], queryFn: () => api<ListRes>(`/staff/concerns?${query}`), placeholderData: keepPreviousData, refetchInterval: 60_000 });
  const set = (k: string, v: string | null) => setParams((p) => { const n = new URLSearchParams(p); if (v) n.set(k, v); else n.delete(k); return n; }, { replace: k !== "id" });

  return (
    <div className={`orders-ws${selected ? " has-panel" : ""}`}>
      <div className="orders-main">
        <PageHead title="Concerns" />
        <div className="filters" role="search">
          <div className="seg" role="group" aria-label="Show">
            {VIEWS.map(([v, label]) => (
              <button key={v} type="button" className={`seg-btn${view === v ? " on" : ""}`} aria-pressed={view === v} onClick={() => set("view", v)}>
                {label}{v === "OPEN" && list.data?.counts.OPEN ? <span className="seg-count mono">{list.data.counts.OPEN}</span> : null}
              </button>
            ))}
          </div>
          <form className="search" onSubmit={(e) => { e.preventDefault(); set("q", search.trim() || null); }}>
            <label htmlFor="concern-search" className="sr-only">Search by subject, customer name, order number or reference</label>
            <input id="concern-search" type="search" value={search} onChange={(e) => { setSearch(e.target.value); if (!e.target.value) set("q", null); }} placeholder="Subject, customer, order no. or C-number" />
            <button className="btn ghost">Search</button>
          </form>
        </div>
        {list.isPending && <p role="status">Loading concerns…</p>}
        {list.isError && <div role="alert" className="notice danger"><p>{list.error.message}</p><button className="btn ghost small" onClick={() => list.refetch()}>Try again</button></div>}
        {list.data && list.data.concerns.length === 0 && (
          <div className="empty-ledger">
            {qText ? <><p>Nothing matches “{qText}”.</p><button className="btn ghost" onClick={() => { setSearch(""); set("q", null); }}>Clear search</button></>
              : <p>No {view === "active" ? "open" : view === "all" ? "" : CONCERN_STATUS_LABELS[view as ConcernStatus].toLowerCase()} concerns right now. Messages from customers appear here.</p>}
          </div>
        )}
        {list.data && list.data.concerns.length > 0 && (
          <div className="table-scroll" aria-busy={list.isFetching || undefined}>
            <table className="ledger">
              <caption className="sr-only">Concerns and feedback, Open first. Choose a reference to open the conversation.</caption>
              <thead><tr><th scope="col">Ref.</th><th scope="col">Status</th><th scope="col">Subject</th><th scope="col">Customer</th><th scope="col">Order</th><th scope="col">Received</th></tr></thead>
              <tbody>
                {list.data.concerns.map((c) => (
                  <tr key={c.id} className={selected === c.id ? "selected" : undefined} onClick={() => set("id", String(c.id))}>
                    <th scope="row"><button type="button" className="linklike mono" aria-current={selected === c.id || undefined} onClick={(e) => { e.stopPropagation(); set("id", String(c.id)); }}>{c.ref}</button></th>
                    <td><StatusMark status={c.status} /></td>
                    <td>{c.subject}<br /><span className="quiet sub">{CONCERN_KIND_LABELS[c.kind]}{c.responses ? ` · ${c.responses} ${c.responses === 1 ? "message" : "messages"}` : ""}</span></td>
                    <td>{c.customerName}</td>
                    <td className="mono nowrap">{c.orderNo ?? ""}</td>
                    <td className="mono nowrap">{formatDateTime(c.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {selected && <ConcernPanel key={selected} id={selected} onClose={() => set("id", null)} />}
    </div>
  );
}

function ConcernPanel({ id, onClose }: { id: number; onClose: () => void }) {
  const qc = useQueryClient();
  const ref = useRef<HTMLElement>(null);
  const d = useQuery({ queryKey: ["staff-concern", id], queryFn: () => api<Detail>(`/staff/concerns/${id}`) });
  const [text, setText] = useState("");
  const [respondKey, setRespondKey] = useState(() => crypto.randomUUID());
  const [fieldErr, setFieldErr] = useState<string[] | undefined>();
  const [msg, setMsg] = useState<{ tone: "ok" | "attention"; text: string } | null>(null);
  useEffect(() => { ref.current?.focus(); }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !(e.target instanceof HTMLTextAreaElement)) onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  const done = (c: Detail, t: string) => { qc.setQueryData(["staff-concern", id], c); void qc.invalidateQueries({ queryKey: ["staff-concerns"] }); setMsg({ tone: "ok", text: t }); };
  const fail = (e: Error) => { setMsg({ tone: "attention", text: e.message }); void d.refetch(); void qc.invalidateQueries({ queryKey: ["staff-concerns"] }); };
  const respond = useMutation({
    mutationFn: (message: string) => post<Detail>(`/staff/concerns/${id}/respond`, { operationKey: respondKey, message }),
    onSuccess: (c) => { setText(""); setRespondKey(crypto.randomUUID()); done(c, "Response sent. The customer was notified."); },
    onError: (e) => { if (e instanceof ApiError && e.fields?.message) { setFieldErr(e.fields.message); return; } fail(e); },
  });
  const move = useMutation({
    mutationFn: (to: "IN_REVIEW" | "RESOLVED") => post<Detail>(`/staff/concerns/${id}/status`, { operationKey: crypto.randomUUID(), to }),
    onSuccess: (c, to) => done(c, `${c.ref} is now ${CONCERN_STATUS_LABELS[to]}.`),
    onError: fail,
  });

  return (
    <>
      <div className="panel-scrim" aria-hidden="true" onClick={onClose} />
      <aside ref={ref} className="side-panel" aria-labelledby="cpanel-h" tabIndex={-1}>
        <div className="panel-head">
          <h2 id="cpanel-h">{d.data ? <span className="mono">{d.data.ref}</span> : "Concern"}</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close concern"><X size={20} aria-hidden="true" /></button>
        </div>
        {d.isPending && <p role="status">Loading…</p>}
        {d.isError && <div role="alert" className="notice danger"><p>{d.error.message}</p><button className="btn ghost small" onClick={() => d.refetch()}>Try again</button></div>}
        {d.data && (() => {
          const c = d.data;
          return (
            <div className="panel-body">
              <p className="panel-status"><StatusMark status={c.status} /> <span className="quiet">{CONCERN_KIND_LABELS[c.kind]}</span></p>
              {msg && <p className={`notice ${msg.tone}`} role={msg.tone === "ok" ? "status" : "alert"}>{msg.text}</p>}
              {c.allowedNext.length > 0 && (
                <div className="panel-actions" aria-label="Status">
                  {c.allowedNext.map((s) => (
                    <button key={s} type="button" className="btn ghost" disabled={move.isPending} onClick={() => { setMsg(null); move.mutate(s); }}>
                      {move.isPending && move.variables === s ? "Saving…" : s === "RESOLVED" ? "Mark resolved" : "Mark in review"}
                    </button>
                  ))}
                </div>
              )}
              <h3 className="panel-sub">{c.subject}</h3>
              <dl className="kv">
                <div><dt>Customer</dt><dd>{c.customer.name}<br /><span className="quiet">{c.customer.email} · <a className="mono" href={`tel:${c.customer.contactNumber}`}>{c.customer.contactNumber}</a></span></dd></div>
                {c.order && <div><dt>Order</dt><dd><Link className="mono" to={`/staff/orders?view=all&q=${c.order.orderNo}`}>{c.order.orderNo}</Link> · {ORDER_STATUS_LABELS[c.order.status]} · {formatPeso(c.order.totalCentavos)}</dd></div>}
              </dl>
              <ol className="thread" aria-label="Conversation">
                <li className="thread-msg theirs"><p className="thread-meta"><strong>{c.customer.name}</strong> · <time dateTime={c.createdAt}>{formatDateTime(c.createdAt)}</time></p><p className="thread-body">{c.message}</p></li>
                {c.thread.map((t) => (
                  <li key={t.id} className={`thread-msg${t.fromCustomer ? " theirs" : " mine"}`}>
                    <p className="thread-meta"><strong>{t.fromCustomer ? c.customer.name : t.author}</strong> · <time dateTime={t.at}>{formatDateTime(t.at)}</time></p>
                    <p className="thread-body">{t.message}</p>
                  </li>
                ))}
              </ol>
              {c.canRespond ? (
                <form className="reply-box" noValidate onSubmit={(e) => {
                  e.preventDefault(); setMsg(null);
                  if (text.trim().length < 5) { setFieldErr(["Write the response the customer will read"]); return; }
                  setFieldErr(undefined); respond.mutate(text);
                }}>
                  <TextArea label="Response to the customer" name="message" maxLength={2000} rows={4} value={text} onChange={(e) => setText(e.target.value)} error={fieldErr} hint="Responses are kept as history and cannot be edited." />
                  <button className="btn" disabled={respond.isPending} aria-busy={respond.isPending || undefined}>{respond.isPending ? "Sending…" : "Send response"}</button>
                </form>
              ) : <p className="quiet">Resolved. No more responses.</p>}
              <h3 className="panel-sub">History</h3>
              <ol className="history">
                {c.history.map((h, i) => (
                  <li key={i}><StatusMark status={h.toStatus} /><span className="mono quiet">{formatDateTime(h.at)}</span><span>{h.actorName ?? "—"}</span>{h.note && <span className="history-reason">{h.note}</span>}</li>
                ))}
              </ol>
            </div>
          );
        })()}
      </aside>
    </>
  );
}
