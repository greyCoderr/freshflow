import { useState } from "react";
import { useSearchParams } from "react-router-dom";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { EMPLOYMENT_STATUS_LABELS, formatPeso, MEMBER_STATUS_LABELS, ORDER_STATUS_LABELS, ORDER_STATUSES, type EmploymentStatus, type MemberStatus, type OrderStatus, type Permission } from "@freshflow/shared";
import { Download, Printer } from "lucide-react";
import { api } from "../../lib/api";
import { useSession } from "../../lib/session";
import { formatDateTime } from "../../lib/format";
import { PageHead } from "../../components/PageHead";
import { PrintHead } from "../../components/PrintHead";

const TABS: { id: string; label: string; needs: Permission; dated: boolean }[] = [
  { id: "sales", label: "Sales", needs: "report.view", dated: true },
  { id: "orders", label: "Orders", needs: "report.view", dated: true },
  { id: "stock", label: "Stock", needs: "inventory.view", dated: true },
  { id: "members", label: "Members", needs: "member.view", dated: false },
  { id: "employees", label: "Employees", needs: "employee.view", dated: false },
];
const phToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila" }).format(new Date());
const nice = (d: string) => new Date(`${d}T12:00:00+08:00`).toLocaleDateString("en-PH", { month: "short", day: "numeric", year: "numeric", timeZone: "Asia/Manila" });

/** Printable reports with a date range; CSV for orders and sales. Tabs appear only for permissions the user holds. */
export function Reports() {
  const s = useSession();
  const tabs = TABS.filter((t) => s.can(t.needs));
  const [params, setParams] = useSearchParams();
  const tab = tabs.find((t) => t.id === params.get("tab")) ?? tabs[0]!;
  const from = params.get("from") ?? `${phToday().slice(0, 8)}01`;
  const to = params.get("to") ?? phToday();
  const status = params.get("status") ?? "";
  const [draft, setDraft] = useState({ from, to });
  const [rangeErr, setRangeErr] = useState("");
  const set = (o: Record<string, string>) => setParams((p) => { const n = new URLSearchParams(p); for (const [k, v] of Object.entries(o)) { if (v) n.set(k, v); else n.delete(k); } return n; }, { replace: true });
  const range = new URLSearchParams({ from, to, ...(tab.id === "orders" && status ? { status } : {}) }).toString();
  const rangeLabel = from === to ? nice(from) : `${nice(from)} to ${nice(to)}`;

  return (
    <>
      <PageHead title="Reports" action={<div className="row-actions">
        {(tab.id === "orders" || tab.id === "sales") && <a className="btn ghost" href={`/api/reports/${tab.id}.csv?${range}`} download><Download size={18} aria-hidden="true" /> Download CSV</a>}
        <button className="btn" onClick={() => window.print()}><Printer size={18} aria-hidden="true" /> Print</button>
      </div>} />
      <PrintHead title={`${tab.label} report`} sub={tab.dated ? rangeLabel : "Current list"} />
      <div className="filters">
        <div className="seg" role="group" aria-label="Report">
          {tabs.map((t) => <button key={t.id} type="button" className={`seg-btn${t.id === tab.id ? " on" : ""}`} aria-pressed={t.id === tab.id} onClick={() => set({ tab: t.id, status: "" })}>{t.label}</button>)}
        </div>
        {tab.dated && (
          <form className="range" noValidate onSubmit={(e) => {
            e.preventDefault();
            if (!draft.from || !draft.to) { setRangeErr("Choose both dates."); return; }
            if (draft.from > draft.to) { setRangeErr("The start date must be on or before the end date."); return; }
            setRangeErr(""); set(draft);
          }}>
            <label>From <input type="date" value={draft.from} max={phToday()} onChange={(e) => setDraft({ ...draft, from: e.target.value })} aria-invalid={!!rangeErr || undefined} aria-describedby={rangeErr ? "range-err" : undefined} /></label>
            <label>To <input type="date" value={draft.to} max={phToday()} onChange={(e) => setDraft({ ...draft, to: e.target.value })} aria-invalid={!!rangeErr || undefined} aria-describedby={rangeErr ? "range-err" : undefined} /></label>
            <button className="btn ghost">Show</button>
            {rangeErr && <span id="range-err" className="err" role="alert">{rangeErr}</span>}
          </form>
        )}
      </div>
      {tab.dated && <p className="quiet no-print">Showing {rangeLabel} (Philippine time).</p>}
      {tab.id === "sales" && <SalesReport range={range} />}
      {tab.id === "orders" && <OrdersReport range={range} status={status} onStatus={(v) => set({ status: v })} />}
      {tab.id === "stock" && <StockReport range={range} />}
      {tab.id === "members" && <MembersReport />}
      {tab.id === "employees" && <EmployeesReport />}
    </>
  );
}

function useReport<T>(path: string) {
  return useQuery({ queryKey: ["report", path], queryFn: () => api<T>(path), placeholderData: keepPreviousData });
}
function State({ q, empty, children }: { q: { isPending: boolean; isError: boolean; error: Error | null; refetch: () => unknown }; empty: boolean; children: React.ReactNode }) {
  if (q.isPending) return <p role="status">Loading the report…</p>;
  if (q.isError) return <div role="alert" className="notice danger"><p>{q.error?.message}</p><button className="btn ghost small" onClick={() => q.refetch()}>Try again</button></div>;
  if (empty) return <div className="empty-ledger"><p>Nothing recorded for this period.</p></div>;
  return <>{children}</>;
}

interface SalesRep { days: { date: string; posCount: number; posCentavos: number; onlineCount: number; onlineCentavos: number }[];
  totals: { posCount: number; posCentavos: number; onlineCount: number; onlineCentavos: number; allCentavos: number } }
function SalesReport({ range }: { range: string }) {
  const q = useReport<SalesRep>(`/reports/sales?${range}`);
  const t = q.data?.totals;
  return (
    <State q={q} empty={!q.data?.days.length}>
      {t && <dl className="tiles">
        <div className="tile"><dt>Counter (POS)</dt><dd className="mono">{formatPeso(t.posCentavos)}</dd><dd className="quiet tile-note">{t.posCount} {t.posCount === 1 ? "sale" : "sales"}</dd></div>
        <div className="tile"><dt>Online (completed)</dt><dd className="mono">{formatPeso(t.onlineCentavos)}</dd><dd className="quiet tile-note">{t.onlineCount} {t.onlineCount === 1 ? "order" : "orders"}</dd></div>
        <div className="tile"><dt>All sales</dt><dd className="mono">{formatPeso(t.allCentavos)}</dd><dd className="quiet tile-note">{t.posCount + t.onlineCount} in total</dd></div>
      </dl>}
      <div className="table-scroll" aria-busy={q.isFetching || undefined}>
        <table className="ledger">
          <caption className="sr-only">Sales per day</caption>
          <thead><tr><th scope="col">Date</th><th scope="col" className="num">POS sales</th><th scope="col" className="num">POS amount</th><th scope="col" className="num">Online orders</th><th scope="col" className="num">Online amount</th><th scope="col" className="num">Day total</th></tr></thead>
          <tbody>
            {q.data?.days.map((d) => (
              <tr key={d.date}><th scope="row" className="mono nowrap">{d.date}</th><td className="num mono">{d.posCount}</td><td className="num mono">{formatPeso(d.posCentavos)}</td>
                <td className="num mono">{d.onlineCount}</td><td className="num mono">{formatPeso(d.onlineCentavos)}</td><td className="num mono">{formatPeso(d.posCentavos + d.onlineCentavos)}</td></tr>
            ))}
          </tbody>
          {t && <tfoot><tr><th scope="row">Total</th><td className="num mono">{t.posCount}</td><td className="num mono">{formatPeso(t.posCentavos)}</td><td className="num mono">{t.onlineCount}</td><td className="num mono">{formatPeso(t.onlineCentavos)}</td><td className="num mono">{formatPeso(t.allCentavos)}</td></tr></tfoot>}
        </table>
      </div>
      <p className="quiet small-note">POS sales count on the day they were paid; online orders on the day they were completed.</p>
    </State>
  );
}

interface OrdersRep { orders: { orderNo: string; createdAt: string; status: OrderStatus; fulfillment: string; items: number; totalCentavos: number; customer?: string }[];
  byStatus: Partial<Record<OrderStatus, { count: number; totalCentavos: number }>>; truncated: boolean }
function OrdersReport({ range, status, onStatus }: { range: string; status: string; onStatus: (v: string) => void }) {
  const q = useReport<OrdersRep>(`/reports/orders?${range}`);
  const names = !!q.data?.orders.some((o) => o.customer !== undefined);
  return (
    <>
      <div className="no-print report-sub">
        <label htmlFor="r-status">Status</label>
        <select id="r-status" className="input slim" value={status} onChange={(e) => onStatus(e.target.value)}>
          <option value="">All statuses</option>{ORDER_STATUSES.map((s) => <option key={s} value={s}>{ORDER_STATUS_LABELS[s]}</option>)}
        </select>
      </div>
      <State q={q} empty={!q.data?.orders.length}>
        {q.data && <ul className="chips">{(Object.entries(q.data.byStatus) as [OrderStatus, { count: number; totalCentavos: number }][]).map(([s, v]) =>
          <li key={s}><strong>{ORDER_STATUS_LABELS[s]}</strong> <span className="mono">{v.count} · {formatPeso(v.totalCentavos)}</span></li>)}</ul>}
        {q.data?.truncated && <p className="notice attention">Only the first 5,000 orders are shown. Choose a shorter period.</p>}
        <div className="table-scroll" aria-busy={q.isFetching || undefined}>
          <table className="ledger">
            <caption className="sr-only">Orders placed in the period</caption>
            <thead><tr><th scope="col">Order no.</th><th scope="col">Placed</th>{names && <th scope="col">Customer</th>}<th scope="col">Status</th><th scope="col" className="num">Items</th><th scope="col" className="num">Total</th></tr></thead>
            <tbody>
              {q.data?.orders.map((o) => (
                <tr key={o.orderNo}><th scope="row" className="mono nowrap">{o.orderNo}</th><td className="mono nowrap">{formatDateTime(o.createdAt)}</td>{names && <td>{o.customer}</td>}
                  <td>{ORDER_STATUS_LABELS[o.status]}</td><td className="num mono">{o.items}</td><td className="num mono">{formatPeso(o.totalCentavos)}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      </State>
    </>
  );
}

interface StockRep { products: { id: number; name: string; unit: string; isActive: boolean; physical: number; reserved: number; available: number; reorderLevel: number; level: "OK" | "LOW" | "OUT"; in: number; soldPos: number; soldOnline: number; adjustedOut: number }[] }
function StockReport({ range }: { range: string }) {
  const q = useReport<StockRep>(`/reports/stock?${range}`);
  return (
    <State q={q} empty={!q.data?.products.length}>
      <div className="table-scroll" aria-busy={q.isFetching || undefined}>
        <table className="ledger">
          <caption className="sr-only">Stock now and movements in the period</caption>
          <thead>
            <tr><th scope="col" rowSpan={2}>Product</th><th scope="colgroup" colSpan={4} className="num">In the period</th><th scope="colgroup" colSpan={3} className="num">Now</th></tr>
            <tr><th scope="col" className="num">In</th><th scope="col" className="num">Sold POS</th><th scope="col" className="num">Sold online</th><th scope="col" className="num">Adjusted out</th><th scope="col" className="num">On hand</th><th scope="col" className="num">Available</th><th scope="col">Level</th></tr>
          </thead>
          <tbody>
            {q.data?.products.map((p) => (
              <tr key={p.id}><th scope="row">{p.name} <span className="quiet">({p.unit}){p.isActive ? "" : " · retired"}</span></th>
                <td className="num mono">{p.in}</td><td className="num mono">{p.soldPos}</td><td className="num mono">{p.soldOnline}</td><td className="num mono">{p.adjustedOut}</td>
                <td className="num mono">{p.physical}</td><td className="num mono">{p.available}</td>
                <td><span className={`mark ${p.level === "OK" ? "mark-done" : p.level === "LOW" ? "mark-attention" : "mark-ended"}`}>{p.level === "OK" ? "OK" : p.level === "LOW" ? "Low" : "Out"}</span></td></tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="quiet small-note">"In" includes stock in and adjustments in. "Now" is the stock at the moment you open the report.</p>
    </State>
  );
}

function MembersReport() {
  const q = useReport<{ members: { id: number; memberNo: string; fullName: string; membershipType: string; contactNumber: string | null; membershipDate: string; status: MemberStatus }[] }>("/members");
  return (
    <State q={q} empty={!q.data?.members.length}>
      <div className="table-scroll">
        <table className="ledger">
          <caption className="sr-only">All members</caption>
          <thead><tr><th scope="col">Member no.</th><th scope="col">Name</th><th scope="col">Type</th><th scope="col">Contact</th><th scope="col">Since</th><th scope="col">Status</th></tr></thead>
          <tbody>{q.data?.members.map((m) => <tr key={m.id}><th scope="row" className="mono nowrap">{m.memberNo}</th><td>{m.fullName}</td><td>{m.membershipType}</td><td className="mono nowrap">{m.contactNumber ?? ""}</td><td className="mono nowrap">{m.membershipDate}</td><td>{MEMBER_STATUS_LABELS[m.status]}</td></tr>)}</tbody>
        </table>
        <p className="quiet table-foot">{q.data?.members.length} members. Contains personal data: keep printed copies secure (RA 10173).</p>
      </div>
    </State>
  );
}

function EmployeesReport() {
  const q = useReport<{ employees: { id: number; employeeNo: string; fullName: string; position: string; department: string; dateHired: string; status: EmploymentStatus }[] }>("/employees");
  return (
    <State q={q} empty={!q.data?.employees.length}>
      <div className="table-scroll">
        <table className="ledger">
          <caption className="sr-only">All employees</caption>
          <thead><tr><th scope="col">Employee no.</th><th scope="col">Name</th><th scope="col">Position</th><th scope="col">Department</th><th scope="col">Hired</th><th scope="col">Status</th></tr></thead>
          <tbody>{q.data?.employees.map((e) => <tr key={e.id}><th scope="row" className="mono nowrap">{e.employeeNo}</th><td>{e.fullName}</td><td>{e.position}</td><td>{e.department}</td><td className="mono nowrap">{e.dateHired}</td><td>{EMPLOYMENT_STATUS_LABELS[e.status]}</td></tr>)}</tbody>
        </table>
        <p className="quiet table-foot">{q.data?.employees.length} employees. Contains personal data: keep printed copies secure (RA 10173).</p>
      </div>
    </State>
  );
}
