import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { EMPLOYMENT_STATUS_LABELS, EMPLOYMENT_STATUSES, HR_RECORD_TYPES, type EmploymentStatus } from "@freshflow/shared";
import { Printer, X } from "lucide-react";
import { api, ApiError, post } from "../../lib/api";
import { useSession } from "../../lib/session";
import { formatDateTime } from "../../lib/format";
import { PageHead } from "../../components/PageHead";
import { Field } from "../../components/Field";
import { SelectField } from "../../components/SelectField";
import { Dialog, TextArea } from "../../components/Dialog";
import { PrintHead } from "../../components/PrintHead";

interface EmployeeRow {
  id: number; employeeNo: string; fullName: string; position: string; department: string; contactNumber: string | null; dateHired: string;
  status: EmploymentStatus; statusReason: string | null; account: { id: number; name: string; login: string } | null;
}
interface HrRecord { id: number; recordType: string; description: string; recordDate: string; createdBy: string; createdAt: string }
interface Detail extends EmployeeRow { records: HrRecord[]; history: { action: string; summary: string | null; actorName: string | null; at: string }[] }
type Fields = Record<string, string[] | undefined>;
const MARK: Record<EmploymentStatus, string> = { ACTIVE: "mark-done", ON_LEAVE: "mark-attention", RESIGNED: "mark-ended", TERMINATED: "mark-ended" };
const Mark = ({ s }: { s: EmploymentStatus }) => <span className={`mark ${MARK[s]}`}>{EMPLOYMENT_STATUS_LABELS[s]}</span>;
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila" }).format(new Date());

/** Human resources (docs/09): employee list, profile, status, append-only HR records. Printable list and profile. */
export function Employees() {
  const s = useSession();
  const canManage = s.can("employee.manage");
  const [params, setParams] = useSearchParams();
  const status = params.get("status") ?? "";
  const dept = params.get("department") ?? "";
  const qText = params.get("q") ?? "";
  const selected = Number(params.get("id")) || null;
  const [search, setSearch] = useState(qText);
  const [adding, setAdding] = useState(false);
  const [notice, setNotice] = useState("");
  const query = new URLSearchParams();
  if (status) query.set("status", status);
  if (dept) query.set("department", dept);
  if (qText) query.set("q", qText);
  const list = useQuery({
    queryKey: ["employees", status, dept, qText], placeholderData: keepPreviousData,
    queryFn: () => api<{ employees: EmployeeRow[]; counts: Partial<Record<EmploymentStatus, number>>; departments: string[] }>(`/employees?${query}`),
  });
  const set = (k: string, v: string | null) => setParams((p) => { const n = new URLSearchParams(p); if (v) n.set(k, v); else n.delete(k); return n; }, { replace: k !== "id" });
  const filtered = !!(status || dept || qText);

  return (
    <div className={`orders-ws${selected ? " has-panel" : ""}`}>
      <div className="orders-main">
        <PageHead title="Employees" action={<div className="row-actions">
          <button className="btn ghost" onClick={() => window.print()}><Printer size={18} aria-hidden="true" /> Print list</button>
          {canManage && <button className="btn" onClick={() => setAdding(true)}>Add employee</button>}
        </div>} />
        <PrintHead title="Employee list" sub={[status && EMPLOYMENT_STATUS_LABELS[status as EmploymentStatus], dept, qText && `search “${qText}”`].filter(Boolean).join(" · ") || "All employees"} />
        {notice && <p className="notice ok no-print" role="status">{notice}</p>}
        <div className="filters" role="search">
          <div className="seg" role="group" aria-label="Employment status">
            {([["", "All"], ...EMPLOYMENT_STATUSES.map((v) => [v, EMPLOYMENT_STATUS_LABELS[v]])] as [string, string][]).map(([v, label]) => (
              <button key={v} type="button" className={`seg-btn${status === v ? " on" : ""}`} aria-pressed={status === v} onClick={() => set("status", v || null)}>{label}</button>
            ))}
          </div>
          <label className="sr-only" htmlFor="e-dept">Filter by department</label>
          <select id="e-dept" className="input slim" value={dept} onChange={(e) => set("department", e.target.value || null)}>
            <option value="">All departments</option>
            {list.data?.departments.map((d) => <option key={d}>{d}</option>)}
          </select>
          <form className="search" onSubmit={(e) => { e.preventDefault(); set("q", search.trim() || null); }}>
            <label htmlFor="employee-search" className="sr-only">Search by name, employee number or position</label>
            <input id="employee-search" type="search" value={search} onChange={(e) => { setSearch(e.target.value); if (!e.target.value) set("q", null); }} placeholder="Name, employee no. or position" />
            <button className="btn ghost">Search</button>
          </form>
        </div>
        {list.isPending && <p role="status">Loading employees…</p>}
        {list.isError && <div role="alert" className="notice danger"><p>{list.error.message}</p><button className="btn ghost small" onClick={() => list.refetch()}>Try again</button></div>}
        {list.data && list.data.employees.length === 0 && (
          <div className="empty-ledger">
            {filtered ? <><p>No employees match these filters.</p><button className="btn ghost" onClick={() => { setSearch(""); setParams(new URLSearchParams()); }}>Clear filters</button></>
              : <p>No employees yet.{canManage ? " Add the first one with “Add employee”." : ""}</p>}
          </div>
        )}
        {list.data && list.data.employees.length > 0 && (
          <div className="table-scroll" aria-busy={list.isFetching || undefined}>
            <table className="ledger">
              <caption className="sr-only">Employees, by name. Choose an employee number to open the profile.</caption>
              <thead><tr><th scope="col">Employee no.</th><th scope="col">Name</th><th scope="col">Position</th><th scope="col">Department</th><th scope="col">Hired</th><th scope="col">Status</th></tr></thead>
              <tbody>
                {list.data.employees.map((e) => (
                  <tr key={e.id} className={selected === e.id ? "selected" : undefined} onClick={() => set("id", String(e.id))}>
                    <th scope="row"><button type="button" className="linklike mono" aria-current={selected === e.id || undefined} onClick={(ev) => { ev.stopPropagation(); set("id", String(e.id)); }}>{e.employeeNo}</button></th>
                    <td>{e.fullName}</td>
                    <td>{e.position}</td>
                    <td>{e.department}</td>
                    <td className="mono nowrap">{e.dateHired}</td>
                    <td><Mark s={e.status} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="quiet table-foot">{list.data.employees.length} {list.data.employees.length === 1 ? "employee" : "employees"}</p>
          </div>
        )}
      </div>
      {selected && <EmployeePanel key={selected} id={selected} canManage={canManage} onClose={() => set("id", null)} />}
      {adding && <EmployeeForm onClose={() => setAdding(false)} onDone={(e) => { setAdding(false); setNotice(`${e.fullName} added as ${e.employeeNo}.`); set("id", String(e.id)); }} />}
    </div>
  );
}

function EmployeeForm({ employee, onClose, onDone }: { employee?: EmployeeRow; onClose: () => void; onDone: (e: EmployeeRow) => void }) {
  const qc = useQueryClient();
  const [operationKey] = useState(() => crypto.randomUUID());
  const [fields, setFields] = useState<Fields>({});
  const [err, setErr] = useState("");
  const users = useQuery({ queryKey: ["linkable-users", employee?.id], queryFn: () => api<{ users: { id: number; name: string; login: string; role: string }[] }>(`/employees/linkable-users${employee ? `?employeeId=${employee.id}` : ""}`) });
  const m = useMutation({
    mutationFn: (b: Record<string, unknown>) => employee ? api<EmployeeRow>(`/employees/${employee.id}`, { method: "PUT", body: JSON.stringify(b) }) : post<EmployeeRow>("/employees", b),
    onSuccess: (r) => { void qc.invalidateQueries({ queryKey: ["employees"] }); void qc.invalidateQueries({ queryKey: ["employee", r.id] }); onDone(r); },
    onError: (e) => {
      if (e instanceof ApiError && e.fields) setFields(e.fields);
      setErr(e instanceof ApiError && e.code === "validation" ? "" : e.message);
    },
  });
  return (
    <Dialog open wide title={employee ? `Edit ${employee.fullName}` : "Add employee"} submitLabel={employee ? "Save changes" : "Add employee"} busy={m.isPending} onClose={onClose} labelId="employee-form"
      onSubmit={(f) => {
        const d = Object.fromEntries(new FormData(f)) as Record<string, string>;
        const fe: Fields = {};
        if ((d.fullName ?? "").trim().length < 2) fe.fullName = ["Enter the full name"];
        if ((d.position ?? "").trim().length < 2) fe.position = ["Enter the position"];
        if ((d.department ?? "").trim().length < 2) fe.department = ["Enter the department"];
        if (!d.dateHired) fe.dateHired = ["Enter the date hired"];
        if (d.contactNumber && !/^(09|\+639)\d{9}$/.test(d.contactNumber.trim())) fe.contactNumber = ["Use a valid PH mobile number, e.g. 09171234567"];
        setFields(fe); setErr("");
        if (Object.keys(fe).length) return;
        const body = { fullName: d.fullName, position: d.position, department: d.department, contactNumber: d.contactNumber, dateHired: d.dateHired, userId: d.userId ? Number(d.userId) : null };
        m.mutate(employee ? body : { ...body, operationKey });
      }}>
      {err && <p className="notice danger" role="alert">{err}</p>}
      <Field label="Full name" name="fullName" required maxLength={120} defaultValue={employee?.fullName} error={fields.fullName} data-autofocus />
      <div className="form-grid">
        <Field label="Position" name="position" required maxLength={80} defaultValue={employee?.position} error={fields.position} />
        <Field label="Department" name="department" required maxLength={80} defaultValue={employee?.department} error={fields.department} />
        <Field label="Date hired" name="dateHired" type="date" required max={today()} defaultValue={employee?.dateHired} error={fields.dateHired} />
        <Field label="Contact number (optional)" name="contactNumber" inputMode="tel" placeholder="09171234567" defaultValue={employee?.contactNumber ?? ""} error={fields.contactNumber} />
      </div>
      <SelectField label="Staff login (optional)" name="userId" placeholder="No login linked" defaultValue={employee?.account ? String(employee.account.id) : ""} error={fields.userId}
        options={(users.data?.users ?? (employee?.account ? [{ id: employee.account.id, name: employee.account.name, login: employee.account.login, role: "" }] : [])).map((u) => ({ value: String(u.id), label: `${u.name} (${u.login})` }))} />
    </Dialog>
  );
}

function EmployeePanel({ id, canManage, onClose }: { id: number; canManage: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const ref = useRef<HTMLElement>(null);
  const d = useQuery({ queryKey: ["employee", id], queryFn: () => api<Detail>(`/employees/${id}`) });
  const [dialog, setDialog] = useState<null | "edit" | "status" | "record">(null);
  const [fieldErr, setFieldErr] = useState<Fields>({});
  const [msg, setMsg] = useState<{ tone: "ok" | "attention"; text: string } | null>(null);
  const [recordKey, setRecordKey] = useState(() => crypto.randomUUID());
  useEffect(() => { ref.current?.focus(); }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !dialog) onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose, dialog]);
  const fail = (e: Error) => { if (e instanceof ApiError && e.fields) { setFieldErr(e.fields); return; } setDialog(null); setMsg({ tone: "attention", text: e.message }); };
  const status = useMutation({
    mutationFn: (v: { to: EmploymentStatus; reason?: string }) => post<EmployeeRow>(`/employees/${id}/status`, v),
    onSuccess: (e) => { setDialog(null); void qc.invalidateQueries({ queryKey: ["employees"] }); void d.refetch(); setMsg({ tone: "ok", text: `${e.fullName} is now ${EMPLOYMENT_STATUS_LABELS[e.status]}.` }); },
    onError: fail,
  });
  const addRecord = useMutation({
    mutationFn: (v: Record<string, string>) => post<{ id: number }>(`/employees/${id}/records`, { ...v, operationKey: recordKey }),
    onSuccess: () => { setDialog(null); setRecordKey(crypto.randomUUID()); void d.refetch(); setMsg({ tone: "ok", text: "Record added." }); },
    onError: fail,
  });
  const open = (k: "edit" | "status" | "record") => { setFieldErr({}); setMsg(null); setDialog(k); };

  return (
    <>
      <div className="panel-scrim" aria-hidden="true" onClick={onClose} />
      <aside ref={ref} className="side-panel" aria-labelledby="epanel-h" tabIndex={-1}>
        <div className="panel-head">
          <h2 id="epanel-h">{d.data ? d.data.fullName : "Employee"}</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close employee profile"><X size={20} aria-hidden="true" /></button>
        </div>
        {d.isPending && <p role="status">Loading…</p>}
        {d.isError && <div role="alert" className="notice danger"><p>{d.error.message}</p><button className="btn ghost small" onClick={() => d.refetch()}>Try again</button></div>}
        {d.data && (() => {
          const e = d.data;
          return (
            <div className="panel-body">
              <PrintHead title={`Employee profile: ${e.fullName}`} sub={e.employeeNo} />
              <p className="panel-status"><Mark s={e.status} /> <span className="mono">{e.employeeNo}</span></p>
              {msg && <p className={`notice ${msg.tone}`} role={msg.tone === "ok" ? "status" : "alert"}>{msg.text}</p>}
              <div className="panel-actions">
                {canManage && <button className="btn" onClick={() => open("record")}>Add HR record</button>}
                {canManage && <button className="btn ghost" onClick={() => open("edit")}>Edit</button>}
                {canManage && <button className="btn ghost" onClick={() => open("status")}>Change status…</button>}
                <button className="btn ghost" onClick={() => window.print()}><Printer size={18} aria-hidden="true" /> Print profile</button>
              </div>
              <dl className="kv">
                <div><dt>Position</dt><dd>{e.position}</dd></div>
                <div><dt>Department</dt><dd>{e.department}</dd></div>
                <div><dt>Date hired</dt><dd className="mono">{e.dateHired}</dd></div>
                <div><dt>Contact</dt><dd>{e.contactNumber ? <a className="mono" href={`tel:${e.contactNumber}`}>{e.contactNumber}</a> : "—"}</dd></div>
                <div><dt>Staff login</dt><dd>{e.account ? <>{e.account.name} <span className="mono quiet">({e.account.login})</span></> : "None linked"}</dd></div>
                {e.statusReason && <div><dt>Status reason</dt><dd>{e.statusReason}</dd></div>}
              </dl>
              <h3 className="panel-sub">HR records</h3>
              {e.records.length === 0 ? <p className="quiet">No records yet.</p> : (
                <ol className="hr-records">
                  {e.records.map((r) => (
                    <li key={r.id}>
                      <p className="hr-rec-head"><strong>{r.recordType}</strong> <span className="mono quiet">{r.recordDate}</span></p>
                      <p className="hr-rec-body">{r.description}</p>
                      <p className="quiet hr-rec-by">Added by {r.createdBy}, {formatDateTime(r.createdAt)}</p>
                    </li>
                  ))}
                </ol>
              )}
              <p className="quiet no-print">Records cannot be edited or deleted. To correct one, add a new record that says what changed.</p>
              <h3 className="panel-sub">History</h3>
              <ol className="history">
                {e.history.map((h, i) => <li key={i}><span className="mono quiet">{formatDateTime(h.at)}</span><span>{h.actorName ?? "—"}</span><span className="history-reason">{h.summary}</span></li>)}
              </ol>
              {dialog === "edit" && <EmployeeForm employee={e} onClose={() => setDialog(null)} onDone={() => { setDialog(null); void d.refetch(); setMsg({ tone: "ok", text: "Changes saved." }); }} />}
              <Dialog open={dialog === "status"} title={`Change status for ${e.fullName}`} submitLabel="Save status" busy={status.isPending} onClose={() => setDialog(null)}
                onSubmit={(f) => {
                  const v = Object.fromEntries(new FormData(f)) as { to: EmploymentStatus; reason: string };
                  if (v.to !== "ACTIVE" && !v.reason.trim()) { setFieldErr({ reason: ["Give a reason for the record."] }); return; }
                  status.mutate({ to: v.to, reason: v.reason.trim() || undefined });
                }}>
                <SelectField label="New status" name="to" defaultValue={e.status} options={EMPLOYMENT_STATUSES.map((v) => ({ value: v, label: EMPLOYMENT_STATUS_LABELS[v] }))} data-autofocus />
                <TextArea label="Reason (needed for leave, resignation and termination)" name="reason" maxLength={300} error={fieldErr.reason} />
              </Dialog>
              <Dialog open={dialog === "record"} title={`Add HR record for ${e.fullName}`} submitLabel="Add record" busy={addRecord.isPending} onClose={() => setDialog(null)}
                onSubmit={(f) => {
                  const v = Object.fromEntries(new FormData(f)) as Record<string, string>;
                  const fe: Fields = {};
                  if (!v.recordType) fe.recordType = ["Choose a record type"];
                  if ((v.description ?? "").trim().length < 3) fe.description = ["Describe the record"];
                  if (!v.recordDate) fe.recordDate = ["Enter the date"];
                  setFieldErr(fe);
                  if (!Object.keys(fe).length) addRecord.mutate(v);
                }}>
                <div className="form-grid">
                  <SelectField label="Type" name="recordType" placeholder="Choose…" options={HR_RECORD_TYPES} error={fieldErr.recordType} data-autofocus />
                  <Field label="Date" name="recordDate" type="date" max={today()} defaultValue={today()} error={fieldErr.recordDate} />
                </div>
                <TextArea label="Description" name="description" maxLength={4000} error={fieldErr.description} />
                <p className="quiet">Saved records cannot be changed later.</p>
              </Dialog>
            </div>
          );
        })()}
      </aside>
    </>
  );
}
