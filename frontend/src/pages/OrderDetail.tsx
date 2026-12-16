import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { formatPeso, ORDER_STATUS_LABELS } from "@freshflow/shared";
import { ApiError, post } from "../lib/api";
import { formatDateTime } from "../lib/format";
import { MY_ORDERS, orderKey, useMyOrder, type CustomerOrderDetail } from "../lib/orders";
import { ReceiptSlip } from "../components/ReceiptSlip";
import { RouteLine } from "../components/RouteLine";
import { StatusMark } from "../components/StatusMark";
import { Dialog, TextArea } from "../components/Dialog";

const NEXT_STEP: Record<string, string> = {
  NEW: "BFDC will check stock and confirm your order. You can still cancel it while it is New.",
  CONFIRMED: "Confirmed. BFDC is getting it ready. To change it now, contact the BFDC office.",
  PREPARING: "Being prepared. We will mark it ready when you can pick it up.",
  READY_FOR_PICKUP: "Ready for pickup. Bring your order number.",
  OUT_FOR_DELIVERY: "On its way to you.",
  COMPLETED: "Completed. Thank you for buying from BFDC.",
  REJECTED: "BFDC could not accept this order. Nothing was charged and the items were put back on sale.",
  CANCELLED: "This order was cancelled. Nothing was charged and the items were put back on sale.",
};

/** Order tracking: route-line timeline, receipt, and Cancel (only while New, with a reason). */
export function OrderDetail() {
  const { orderNo = "" } = useParams();
  const qc = useQueryClient();
  const q = useMyOrder(orderNo);
  const [open, setOpen] = useState(false);
  // One key per dialog opening: a retry after a lost connection sends the same key and cannot cancel twice.
  const [key, setKey] = useState(() => crypto.randomUUID());
  const [fieldErr, setFieldErr] = useState<string[] | undefined>();
  const [done, setDone] = useState("");

  const cancel = useMutation({
    mutationFn: (reason: string) => post<CustomerOrderDetail & { replayed: boolean }>(`/orders/${encodeURIComponent(orderNo)}/cancel`, { operationKey: key, reason }),
    onSuccess: (o) => {
      qc.setQueryData(orderKey(orderNo), o);
      void qc.invalidateQueries({ queryKey: MY_ORDERS });
      void qc.invalidateQueries({ queryKey: ["products"] });
      setOpen(false); setDone("Your order is cancelled. The items are back on sale.");
    },
    onError: (e) => {
      if (e instanceof ApiError && e.fields?.reason) { setFieldErr(e.fields.reason); return; }
      // Status moved on (staff confirmed meanwhile): close and show the fresh order with the server's message.
      if (e instanceof ApiError && e.code === "not_cancellable") { setOpen(false); void q.refetch(); }
    },
  });

  if (q.isPending) return <p role="status">Loading your order…</p>;
  if (q.isError) {
    const nf = q.error instanceof ApiError && q.error.status === 404;
    return (
      <section className="empty" role="alert">
        <h1>{nf ? "Order not found" : "Could not load this order"}</h1>
        <p>{q.error.message}</p>
        <p className="row-actions">{!nf && <button className="btn ghost" onClick={() => q.refetch()}>Try again</button>}<Link className="btn ghost" to="/orders">Back to My Orders</Link></p>
      </section>
    );
  }
  const o = q.data;
  const ended = o.status === "REJECTED" || o.status === "CANCELLED";
  const units = o.items.reduce((n, i) => n + i.quantity, 0);
  const cancelErr = cancel.error instanceof ApiError && !cancel.error.fields ? cancel.error.message : cancel.error && !(cancel.error instanceof ApiError) ? "Could not cancel. Check your connection and try again." : "";

  return (
    <div className="track">
      <p className="crumb"><Link to="/orders">My Orders</Link> <span aria-hidden="true">/</span> <span className="mono">{o.orderNo}</span></p>
      <header className="track-head">
        <div>
          <h1>Order <span className="mono track-no">{o.orderNo}</span></h1>
          <p className="quiet">Placed <time dateTime={o.createdAt}>{formatDateTime(o.createdAt)}</time> · {o.fulfillment === "PICKUP" ? "Pickup" : "Delivery"}</p>
        </div>
        <StatusMark status={o.status} />
      </header>
      {done && <p className="notice ok" role="status">{done}</p>}
      {!open && cancelErr && <p className="notice attention" role="alert">{cancelErr}</p>}
      <p className={`notice${ended ? " danger" : o.status === "COMPLETED" ? " ok" : ""}`}>{NEXT_STEP[o.status]}</p>

      <div className="track-grid">
        <section aria-labelledby="progress-h" className="track-progress">
          <h2 id="progress-h" className="section-title">Progress</h2>
          <RouteLine status={o.status} fulfillment={o.fulfillment} history={o.history} />
          {o.cancellable && (
            <div className="track-cancel">
              <button type="button" className="btn ghost danger-text" onClick={() => { setKey(crypto.randomUUID()); setFieldErr(undefined); cancel.reset(); setOpen(true); }}>
                Cancel this order
              </button>
              <p className="hint">Possible only while the order is {ORDER_STATUS_LABELS.NEW}.</p>
            </div>
          )}
          <p className="hint"><Link to={`/concerns?order=${o.orderNo}`}>Report a problem or send feedback about this order</Link></p>
        </section>
        <ReceiptSlip title="Receipt" className="track-slip"
          meta={<span>{units} {units === 1 ? "item" : "items"} · {o.contactName} · {o.contactNumber}</span>}
          lines={o.items.map((i) => ({ key: i.productId, label: i.productName, detail: ` × ${i.quantity} @ ${formatPeso(i.unitPriceCentavos)}`, amountCentavos: i.subtotalCentavos }))}
          totalCentavos={o.totalCentavos}>
          {o.note && <p className="receipt-note">Note: {o.note}</p>}
        </ReceiptSlip>
      </div>

      <Dialog open={open} title="Cancel this order?" submitLabel="Yes, cancel order" danger busy={cancel.isPending}
        onClose={() => setOpen(false)}
        onSubmit={(f) => {
          const reason = String(new FormData(f).get("reason") ?? "").trim();
          if (reason.length < 3) { setFieldErr(["Tell us briefly why you are cancelling"]); return; }
          cancel.mutate(reason);
        }}>
        <p>Order <span className="mono">{o.orderNo}</span> · {formatPeso(o.totalCentavos)}. The items go back on sale and this cannot be undone.</p>
        {cancelErr && <p className="notice attention" role="alert">{cancelErr}</p>}
        <TextArea label="Reason" name="reason" maxLength={300} required error={fieldErr} data-autofocus hint="BFDC staff will see this." />
      </Dialog>
    </div>
  );
}
