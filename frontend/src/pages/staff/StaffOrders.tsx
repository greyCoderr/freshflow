import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { formatPeso, ORDER_STATUS_LABELS, ORDER_STATUSES, REASON_REQUIRED, type OrderStatus } from "@freshflow/shared";
import { X } from "lucide-react";
import { api, ApiError, post } from "../../lib/api";
import { formatDateTime } from "../../lib/format";
import { PageHead } from "../../components/PageHead";
import { StatusMark } from "../../components/StatusMark";
import { Dialog, TextArea } from "../../components/Dialog";

interface Row { id: number; orderNo: string; status: OrderStatus; fulfillment: string; customerName: string; contactName: string; contactNumber: string; totalCentavos: number; itemCount: number; createdAt: string }
interface ListRes { orders: Row[]; counts: Partial<Record<OrderStatus, number>> }
interface Detail {
  id: number; orderNo: string; status: OrderStatus; fulfillment: "PICKUP" | "DELIVERY"; deducted: boolean; deductAt: string;
  customer: { name: string; email: string }; contactName: string; contactNumber: string; address: string | null; note: string | null;
  totalCentavos: number; createdAt: string;
  items: { productId: number; productName: string; unit: string; unitPriceCentavos: number; quantity: number; subtotalCentavos: number }[];
  history: { fromStatus: string | null; toStatus: string; reason: string | null; actorRole: string | null; actorName: string | null; at: string }[];
  allowedNext: OrderStatus[];
}

const ACTION: Record<OrderStatus, string> = {
  NEW: "New", CONFIRMED: "Confirm order", PREPARING: "Start preparing", READY_FOR_PICKUP: "Mark ready for pickup",
  OUT_FOR_DELIVERY: "Mark out for delivery", COMPLETED: "Mark completed", REJECTED: "Reject…", CANCELLED: "Cancel order…",
};
const VIEWS = [["active", "Active"], ["NEW", "New"], ["CONFIRMED", "Confirmed"], ["PREPARING", "Preparing"], ["READY_FOR_PICKUP", "Ready"], ["all", "All"]] as const;

/** 07 §8 Orders: ledger table, New first; a row opens the right-side detail panel with only the allowed next steps. */
export function StaffOrders() {
  const [params, setParams] = useSearchParams();
  const view = params.get("view") ?? "active";
  const qText = params.get("q") ?? "";
  const selected = Number(params.get("id")) || null;
  const [search, setSearch] = useState(qText);

  const query = new URLSearchParams();
  if (ORDER_STATUSES.includes(view as OrderStatus)) query.set("status", view); else query.set("view", view === "all" ? "all" : "active");
  if (qText) query.set("q", qText);
  const list = useQuery({ queryKey: ["staff-orders", view, qText], queryFn: () => api<ListRes>(`/staff/orders?${query}`), placeholderData: keepPreviousData, refetchInterval: 30_000 });

  const set = (k: string, v: string | null) => setParams((p) => { const n = new URLSearchParams(p); if (v) n.set(k, v); else n.delete(k); return n; }, { replace: k !== "id" });

  return (
    <div className={`orders-ws${selected ? " has-panel" : ""}`}>
      <div className="orders-main">
        <PageHead title="Orders" />
        <div className="filters" role="search">
          <div className="seg" role="group" aria-label="Show">
            {VIEWS.map(([v, label]) => (
              <button key={v} type="button" className={`seg-btn${view === v ? " on" : ""}`} aria-pressed={view === v} onClick={() => set("view", v)}>
                {label}{v === "NEW" && list.data?.counts.NEW ? <span className="seg-count mono">{list.data.counts.NEW}</span> : null}
              </button>
            ))}
          </div>
          <form className="search" onSubmit={(e) => { e.preventDefault(); set("q", search.trim() || null); }}>
            <label htmlFor="order-search" className="sr-only">Search by order number or customer name</label>
            <input id="order-search" type="search" value={search} onChange={(e) => { setSearch(e.target.value); if (!e.target.value) set("q", null); }} placeholder="Order no. or customer name" />
            <button className="btn ghost">Search</button>
          </form>
        </div>

        {list.isPending && <p role="status">Loading orders…</p>}
        {list.isError && <ErrorBox error={list.error} retry={() => list.refetch()} />}
        {list.data && list.data.orders.length === 0 && (
          <div className="empty-ledger">
            {qText ? <><p>No orders match “{qText}”.</p><button className="btn ghost" onClick={() => { setSearch(""); set("q", null); }}>Clear search</button></>
              : <p>No {view === "all" ? "" : view === "active" ? "active " : ORDER_STATUS_LABELS[view as OrderStatus].toLowerCase() + " "}orders right now. New orders from the shop appear here.</p>}
          </div>
        )}
        {list.data && list.data.orders.length > 0 && (
          <div className="table-scroll" aria-busy={list.isFetching || undefined}>
            <table className="ledger">
              <caption className="sr-only">Orders, New first. Choose an order number to open its details.</caption>
              <thead><tr><th scope="col">Order no.</th><th scope="col">Status</th><th scope="col">Customer</th><th scope="col" className="num">Items</th><th scope="col" className="num">Total</th><th scope="col">Placed</th></tr></thead>
              <tbody>
                {list.data.orders.map((o) => (
                  <tr key={o.id} className={selected === o.id ? "selected" : undefined} onClick={() => set("id", String(o.id))}>
                    <th scope="row"><button type="button" className="linklike mono" aria-current={selected === o.id || undefined} onClick={(e) => { e.stopPropagation(); set("id", String(o.id)); }}>{o.orderNo}</button></th>
                    <td><StatusMark status={o.status} /></td>
                    <td>{o.customerName}{o.contactName !== o.customerName && <span className="quiet sub"> for {o.contactName}</span>}</td>
                    <td className="num mono">{o.itemCount}</td>
                    <td className="num mono">{formatPeso(o.totalCentavos)}</td>
                    <td className="mono nowrap">{formatDateTime(o.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {selected && <OrderPanel key={selected} id={selected} onClose={() => set("id", null)} />}
    </div>
  );
}

function ErrorBox({ error, retry }: { error: Error; retry: () => void }) {
  const forbidden = error instanceof ApiError && error.status === 403;
  return (
    <div role="alert" className={`notice ${forbidden ? "attention" : "danger"}`}>
      <p>{forbidden ? "Your account does not have access to orders. Ask an administrator if you need it." : error.message}</p>
      {!forbidden && <button className="btn ghost small" onClick={retry}>Try again</button>}
    </div>
  );
}

function OrderPanel({ id, onClose }: { id: number; onClose: () => void }) {
  const qc = useQueryClient();
  const ref = useRef<HTMLElement>(null);
  const d = useQuery({ queryKey: ["staff-order", id], queryFn: () => api<Detail>(`/staff/orders/${id}`) });
  const [reasonFor, setReasonFor] = useState<OrderStatus | null>(null);
  const [fieldErr, setFieldErr] = useState<string[] | undefined>();
  const [msg, setMsg] = useState<{ tone: "ok" | "attention"; text: string } | null>(null);

  useEffect(() => { ref.current?.focus(); }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !reasonFor) onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose, reasonFor]);

  const move = useMutation({
    mutationFn: (v: { to: OrderStatus; reason?: string; operationKey: string }) => post<Detail>(`/staff/orders/${id}/status`, v),
    onSuccess: (o, v) => {
      qc.setQueryData(["staff-order", id], o);
      void qc.invalidateQueries({ queryKey: ["staff-orders"] });
      void qc.invalidateQueries({ queryKey: ["inventory"] });
      setReasonFor(null);
      setMsg({ tone: "ok", text: `${o.orderNo} is now ${ORDER_STATUS_LABELS[v.to]}.${o.deducted && v.to === o.deductAt ? " Stock was deducted." : ""}` });
    },
    onError: (e) => {
      if (e instanceof ApiError && e.fields?.reason) { setFieldErr(e.fields.reason); return; }
      setReasonFor(null);
      setMsg({ tone: "attention", text: e.message });
      // Someone else moved it: show the current state.
      if (e instanceof ApiError && (e.code === "invalid_transition" || e.code === "forbidden")) { void d.refetch(); void qc.invalidateQueries({ queryKey: ["staff-orders"] }); }
    },
  });
  const go = (to: OrderStatus) => {
    setMsg(null);
    if (REASON_REQUIRED.includes(to)) { setFieldErr(undefined); setReasonFor(to); return; }
    move.mutate({ to, operationKey: crypto.randomUUID() });
  };

  return (
    <>
      <div className="panel-scrim" aria-hidden="true" onClick={onClose} />
      <aside ref={ref} className="side-panel" aria-labelledby="panel-h" tabIndex={-1}>
        <div className="panel-head">
          <h2 id="panel-h">{d.data ? <span className="mono">{d.data.orderNo}</span> : "Order"}</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close order details"><X size={20} aria-hidden="true" /></button>
        </div>
        {d.isPending && <p role="status">Loading order…</p>}
        {d.isError && <ErrorBox error={d.error} retry={() => d.refetch()} />}
        {d.data && (() => {
          const o = d.data;
          const forward = o.allowedNext.filter((s) => !REASON_REQUIRED.includes(s));
          const ending = o.allowedNext.filter((s) => REASON_REQUIRED.includes(s));
          return (
            <div className="panel-body">
              <p className="panel-status"><StatusMark status={o.status} /> <span className="quiet">{o.fulfillment === "PICKUP" ? "Pickup" : "Delivery"} · {o.deducted ? "stock deducted" : o.status === "NEW" ? "stock reserved" : ""}</span></p>
              {msg && <p className={`notice ${msg.tone}`} role={msg.tone === "ok" ? "status" : "alert"}>{msg.text}</p>}

              {o.allowedNext.length > 0 ? (
                <div className="panel-actions" aria-label="Next step">
                  {forward.map((s, i) => (
                    <button key={s} type="button" className={`btn${i === 0 ? "" : " ghost"}`} disabled={move.isPending} onClick={() => go(s)}>
                      {move.isPending && move.variables?.to === s ? "Saving…" : ACTION[s]}
                    </button>
                  ))}
                  {ending.map((s) => <button key={s} type="button" className="btn ghost danger-text" disabled={move.isPending} onClick={() => go(s)}>{ACTION[s]}</button>)}
                </div>
              ) : <p className="quiet">{o.status === "COMPLETED" || o.status === "REJECTED" || o.status === "CANCELLED" ? "This order is closed. Nothing more to do." : "No next step is open to your account. An administrator can cancel late orders."}</p>}

              <dl className="kv">
                <div><dt>Customer</dt><dd>{o.customer.name}<br /><span className="quiet">{o.customer.email}</span></dd></div>
                <div><dt>Contact</dt><dd>{o.contactName} · <a href={`tel:${o.contactNumber}`} className="mono">{o.contactNumber}</a></dd></div>
                {o.address && <div><dt>Address</dt><dd>{o.address}</dd></div>}
                {o.note && <div><dt>Customer note</dt><dd>{o.note}</dd></div>}
                <div><dt>Placed</dt><dd className="mono">{formatDateTime(o.createdAt)}</dd></div>
              </dl>

              <h3 className="panel-sub">Items</h3>
              <table className="ledger compact">
                <thead><tr><th scope="col">Product</th><th scope="col" className="num">Qty</th><th scope="col" className="num">Subtotal</th></tr></thead>
                <tbody>
                  {o.items.map((i) => (
                    <tr key={i.productId}><td>{i.productName}<br /><span className="quiet sub">{i.unit} · {formatPeso(i.unitPriceCentavos)}</span></td><td className="num mono">{i.quantity}</td><td className="num mono">{formatPeso(i.subtotalCentavos)}</td></tr>
                  ))}
                </tbody>
                <tfoot><tr><th scope="row" colSpan={2}>Total</th><td className="num mono total">{formatPeso(o.totalCentavos)}</td></tr></tfoot>
              </table>

              <h3 className="panel-sub">History</h3>
              <ol className="history">
                {o.history.map((h, i) => (
                  <li key={i}>
                    <StatusMark status={h.toStatus} />
                    <span className="mono quiet">{formatDateTime(h.at)}</span>
                    <span>{h.actorName ?? "—"}{h.actorRole && <span className="quiet"> ({h.actorRole.replace("_", " ").toLowerCase()})</span>}</span>
                    {h.reason && <span className="history-reason">Reason: {h.reason}</span>}
                  </li>
                ))}
              </ol>

              <Dialog open={!!reasonFor} title={reasonFor === "REJECTED" ? `Reject ${o.orderNo}?` : `Cancel ${o.orderNo}?`}
                submitLabel={reasonFor === "REJECTED" ? "Reject order" : "Cancel order"} danger busy={move.isPending}
                onClose={() => setReasonFor(null)}
                onSubmit={(f) => {
                  const reason = String(new FormData(f).get("reason") ?? "").trim();
                  if (!reason) { setFieldErr(["Give a reason. The customer will see it."]); return; }
                  move.mutate({ to: reasonFor!, reason, operationKey: crypto.randomUUID() });
                }}>
                <p>{o.deducted ? "Stock was already deducted for this order. It goes back into stock with an adjustment." : "The reserved stock is released and goes back on sale."} The customer sees the reason.</p>
                <TextArea label="Reason" name="reason" maxLength={300} error={fieldErr} data-autofocus />
              </Dialog>
            </div>
          );
        })()}
      </aside>
    </>
  );
}
