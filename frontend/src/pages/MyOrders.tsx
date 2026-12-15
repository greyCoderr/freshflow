import { Link } from "react-router-dom";
import { formatPeso } from "@freshflow/shared";
import { useMyOrders, type OrderSummary } from "../lib/orders";
import { formatDateTime } from "../lib/format";
import { StatusMark } from "../components/StatusMark";
import { BottleSketch } from "../components/BottleSketch";

function Row({ o }: { o: OrderSummary }) {
  const more = o.lines - o.firstItems.length;
  return (
    <li className="orow">
      <Link to={`/orders/${o.orderNo}`} className="orow-link">
        <span className="orow-no mono">{o.orderNo}</span>
        <span className="orow-items">{o.firstItems.join(", ")}{more > 0 ? ` and ${more} more` : ""}</span>
        <span className="orow-meta"><time dateTime={o.createdAt}>{formatDateTime(o.createdAt)}</time> · {o.itemCount} {o.itemCount === 1 ? "item" : "items"} · {o.fulfillment === "PICKUP" ? "Pickup" : "Delivery"}</span>
        <span className="orow-status"><StatusMark status={o.status} /></span>
        <span className="orow-total mono">{formatPeso(o.totalCentavos)}</span>
      </Link>
    </li>
  );
}

/** My Orders: active orders first, then past ones; newest first in each group (the server sorts). */
export function MyOrders() {
  const q = useMyOrders();
  if (q.isPending) return <p role="status">Loading your orders…</p>;
  if (q.isError) return <div role="alert" className="notice danger"><p>{q.error.message}</p><button className="btn ghost" onClick={() => q.refetch()}>Try again</button></div>;
  const active = q.data.filter((o) => o.active);
  const past = q.data.filter((o) => !o.active);
  if (q.data.length === 0) {
    return (
      <section className="empty">
        <BottleSketch />
        <h1>No orders yet</h1>
        <p>When you place an order, you can follow it here until it is ready. <Link to="/products">Browse products</Link></p>
      </section>
    );
  }
  return (
    <div className="orders">
      <h1>My Orders</h1>
      <section aria-labelledby="active-h">
        <h2 id="active-h" className="section-title">Active <span className="count mono">{active.length}</span></h2>
        {active.length ? <ul className="olist">{active.map((o) => <Row key={o.orderNo} o={o} />)}</ul> : <p className="quiet">Nothing in progress right now.</p>}
      </section>
      {past.length > 0 && (
        <section aria-labelledby="past-h">
          <h2 id="past-h" className="section-title">Past <span className="count mono">{past.length}</span></h2>
          <ul className="olist">{past.map((o) => <Row key={o.orderNo} o={o} />)}</ul>
        </section>
      )}
    </div>
  );
}
