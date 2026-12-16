import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { formatPeso, ORDER_STATUS_LABELS, ROLE_LABELS, type OrderStatus } from "@freshflow/shared";
import { useSession } from "../../lib/session";
import { api } from "../../lib/api";
import { formatDateTime } from "../../lib/format";
import { PageHead } from "../../components/PageHead";
import { STAFF_NAV } from "../../layouts/staffNav";

interface Dash {
  date: string;
  sales: { pos: { count: number; totalCentavos: number }; online: { count: number; totalCentavos: number } };
  activeOrders: Record<OrderStatus, number>;
  waiting: { count: number; oldestAt: string | null };
  lowStock: { count: number; items: { productId: number; name: string; unit: string; available: number; reorderLevel: number; level: "LOW" | "OUT" }[] };
  openConcerns: number;
  recentOrders: { orderNo: string; status: OrderStatus; totalCentavos: number; fulfillment: string; createdAt: string }[] | null;
}

function greeting(d = new Date()) {
  const h = d.getHours();
  return h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
}
const longDate = (d: string) => new Date(`${d}T12:00:00+08:00`).toLocaleDateString("en-PH", { weekday: "long", month: "long", day: "numeric", year: "numeric", timeZone: "Asia/Manila" });

/** Today at a glance, from stored rows only. Staff without report.view see their sections only. */
export function Dashboard() {
  const s = useSession();
  const u = s.user!;
  const sections = STAFF_NAV.filter((n) => n.permission && s.can(n.permission));
  const canFigures = s.can("report.view");
  const q = useQuery({ queryKey: ["dashboard"], queryFn: () => api<Dash>("/reports/dashboard"), enabled: canFigures, refetchInterval: 60_000 });
  const d = q.data;
  return (
    <>
      <PageHead title="Dashboard" />
      <p className="lead">{greeting()}, {u.fullName.split(" ")[0]}. You are signed in as <strong>{ROLE_LABELS[u.role]}</strong>.</p>
      {canFigures && (
        <section aria-labelledby="today-h" className="ruled-section" aria-busy={q.isFetching || undefined}>
          <h2 id="today-h">Today{d ? <span className="quiet h-sub">, {longDate(d.date)}</span> : null}</h2>
          {q.isPending && <p role="status">Loading today's figures…</p>}
          {q.isError && <div role="alert" className="notice danger"><p>{q.error.message}</p><button className="btn ghost small" onClick={() => q.refetch()}>Try again</button></div>}
          {d && (
            <>
              <dl className="tiles">
                <div className="tile"><dt>Counter sales (POS)</dt><dd className="mono">{formatPeso(d.sales.pos.totalCentavos)}</dd><dd className="quiet tile-note">{d.sales.pos.count} {d.sales.pos.count === 1 ? "sale" : "sales"} paid today</dd></div>
                <div className="tile"><dt>Online orders completed</dt><dd className="mono">{formatPeso(d.sales.online.totalCentavos)}</dd><dd className="quiet tile-note">{d.sales.online.count} completed today</dd></div>
                <div className={`tile${d.waiting.count ? " tile-attention" : ""}`}><dt>Orders waiting</dt><dd className="mono">{d.waiting.count}</dd>
                  <dd className="quiet tile-note">{d.waiting.oldestAt ? `Oldest placed ${formatDateTime(d.waiting.oldestAt)}` : "None waiting for a reply"}</dd></div>
                <div className={`tile${d.lowStock.count ? " tile-attention" : ""}`}><dt>Low or out of stock</dt><dd className="mono">{d.lowStock.count}</dd><dd className="quiet tile-note">{d.lowStock.count === 1 ? "product" : "products"} at or below reorder level</dd></div>
                <div className={`tile${d.openConcerns ? " tile-attention" : ""}`}><dt>Open concerns</dt><dd className="mono">{d.openConcerns}</dd><dd className="quiet tile-note">Open or in review</dd></div>
              </dl>
              <p className="quiet small-note">Sales count POS sales when paid and online orders when completed. Figures refresh every minute.</p>
              <div className="dash-grid">
                <section aria-labelledby="active-h">
                  <h3 id="active-h">Active orders by status</h3>
                  <ul className="dash-list">
                    {(Object.keys(d.activeOrders) as OrderStatus[]).map((st) => (
                      <li key={st} className="leader"><span>{ORDER_STATUS_LABELS[st]}</span><span className="mono">{d.activeOrders[st]}</span></li>
                    ))}
                  </ul>
                  {s.can("order.manage") && <Link className="btn ghost small" to="/staff/orders">Open Orders</Link>}
                </section>
                <section aria-labelledby="low-h">
                  <h3 id="low-h">Low stock</h3>
                  {d.lowStock.items.length === 0 ? <p className="quiet">Every product is above its reorder level.</p> : (
                    <ul className="dash-list">
                      {d.lowStock.items.map((i) => (
                        <li key={i.productId} className="leader"><span>{i.name} <span className="quiet">({i.unit})</span></span><span className="mono nowrap">{i.level === "OUT" ? "Out" : `${i.available} left`}</span></li>
                      ))}
                    </ul>
                  )}
                  {s.can("inventory.view") && <Link className="btn ghost small" to="/staff/inventory">Open Inventory</Link>}
                </section>
                {d.recentOrders && (
                  <section aria-labelledby="recent-h" className="dash-wide">
                    <h3 id="recent-h">Recent orders</h3>
                    {d.recentOrders.length === 0 ? <p className="quiet">No orders yet.</p> : (
                      <div className="table-scroll">
                        <table className="ledger">
                          <thead><tr><th scope="col">Order no.</th><th scope="col">Placed</th><th scope="col">Status</th><th scope="col" className="num">Total</th></tr></thead>
                          <tbody>
                            {d.recentOrders.map((o) => (
                              <tr key={o.orderNo}>
                                <th scope="row" className="nowrap"><Link className="mono" to={`/staff/orders?view=all&q=${encodeURIComponent(o.orderNo)}`}>{o.orderNo}</Link></th>
                                <td className="mono nowrap">{formatDateTime(o.createdAt)}</td>
                                <td>{ORDER_STATUS_LABELS[o.status]}</td>
                                <td className="num mono">{formatPeso(o.totalCentavos)}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </section>
                )}
              </div>
            </>
          )}
        </section>
      )}
      <section aria-labelledby="sec-h" className="ruled-section">
        <h2 id="sec-h">Your sections</h2>
        <ul className="index-list">
          {sections.map(({ to, label, icon: Icon }) => (
            <li key={to}><Link to={to}><Icon size={20} strokeWidth={1.5} aria-hidden /> <span>{label}</span></Link></li>
          ))}
        </ul>
      </section>
    </>
  );
}
