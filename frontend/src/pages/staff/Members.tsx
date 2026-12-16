import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { MEMBER_STATUS_LABELS, MEMBERSHIP_TYPES, type MemberStatus } from "@freshflow/shared";
import { Printer, X } from "lucide-react";
import { api, ApiError, post } from "../../lib/api";
import { useSession } from "../../lib/session";
import { formatDateTime } from "../../lib/format";
import { PageHead } from "../../components/PageHead";
import { Field } from "../../components/Field";
import { SelectField } from "../../components/SelectField";
import { Dialog, TextArea } from "../../components/Dialog";
import { PrintHead } from "../../components/PrintHead";

export interface MemberRow {
  id: number; memberNo: string; fullName: string; address: string | null; contactNumber: string | null; membershipType: string;
  membershipDate: string; status: MemberStatus; statusReason: string | null; hasAccount: boolean; createdAt: string; updatedAt: string;
}
interface Detail extends MemberRow { history: { action: string; summary: string | null; actorName: string | null; at: string }[] }
type Fields = Record<string, string[] | undefined>;
const MARK: Record<MemberStatus, string> = { PENDING: "mark-attention", ACTIVE: "mark-done", INACTIVE: "mark-ended" };
export const MemberMark = ({ s }: { s: MemberStatus }) => <span className={`mark ${MARK[s]}`}>{MEMBER_STATUS_LABELS[s]}</span>;
const STATUS_VIEWS = [["", "All"], ["PENDING", "Pending"], ["ACTIVE", "Active"], ["INACTIVE", "Inactive"]] as const;

/** Membership profiling (docs/09): search, register walk-ins, approve applications, edit, deactivate; printable list and profile. */
export function Members() {
  const s = useSession();
  const canManage = s.can("member.manage");
  const [params, setParams] = useSearchParams();
  const status = params.get("status") ?? "";
  const type = params.get("type") ?? "";
  const qText = params.get("q") ?? "";
  const selected = Number(params.get("id")) || null;
  const [search, setSearch] = useState(qText);
  const [adding, setAdding] = useState(false);
  const [notice, setNotice] = useState("");
  const query = new URLSearchParams();
  if (status) query.set("status", status);
  if (type) query.set("type", type);
  if (qText) query.set("q", qText);
  const list = useQuery({ queryKey: ["members", status, type, qText], queryFn: () => api<{ members: MemberRow[]; counts: Partial<Record<MemberStatus, number>> }>(`/members?${query}`), placeholderData: keepPreviousData });
  const set = (k: string, v: string | null) => setParams((p) => { const n = new URLSearchParams(p); if (v) n.set(k, v); else n.delete(k); return n; }, { replace: k !== "id" });
  const filtered = !!(status || type || qText);

  return (
    <div className={`orders-ws${selected ? " has-panel" : ""}`}>
      <div className="orders-main">
        <PageHead title="Members" action={<div className="row-actions">
          <button className="btn ghost" onClick={() => window.print()}><Printer size={18} aria-hidden="true" /> Print list</button>
          {canManage && <button className="btn" onClick={() => setAdding(true)}>Register member</button>}
        </div>} />
        <PrintHead title="Member list" sub={[status && MEMBER_STATUS_LABELS[status as MemberStatus], type, qText && `search “${qText}”`].filter(Boolean).join(" · ") || "All members"} />
        {notice && <p className="notice ok no-print" role="status">{notice}</p>}
        <div className="filters" role="search">
          <div className="seg" role="group" aria-label="Status">
            {STATUS_VIEWS.map(([v, label]) => (
              <button key={v} type="button" className={`seg-btn${status === v ? " on" : ""}`} aria-pressed={status === v} onClick={() => set("status", v || null)}>
                {label}{v === "PENDING" && list.data?.counts.PENDING ? <span className="seg-count mono">{list.data.counts.PENDING}</span> : null}
              </button>
            ))}
          </div>
          <label className="sr-only" htmlFor="m-type">Filter by membership type</label>
          <select id="m-type" className="input slim" value={type} onChange={(e) => set("type", e.target.value || null)}>
            <option value="">All types</option>
            {MEMBERSHIP_TYPES.map((t) => <option key={t}>{t}</option>)}
          </select>
          <form className="search" onSubmit={(e) => { e.preventDefault(); set("q", search.trim() || null); }}>
            <label htmlFor="member-search" className="sr-only">Search by name, member number or contact number</label>
            <input id="member-search" type="search" value={search} onChange={(e) => { setSearch(e.target.value); if (!e.target.value) set("q", null); }} placeholder="Name, member no. or contact" />
            <button className="btn ghost">Search</button>
          </form>
        </div>
        {list.isPending && <p role="status">Loading members…</p>}
        {list.isError && <div role="alert" className="notice danger"><p>{list.error.message}</p><button className="btn ghost small" onClick={() => list.refetch()}>Try again</button></div>}
        {list.data && list.data.members.length === 0 && (
          <div className="empty-ledger">
            {filtered ? <><p>No members match these filters.</p><button className="btn ghost" onClick={() => { setSearch(""); setParams(new URLSearchParams()); }}>Clear filters</button></>
              : <p>No members yet. {canManage ? "Register walk-in members here; customer applications appear as Pending." : "Membership/HR registers members."}</p>}
          </div>
        )}
        {list.data && list.data.members.length > 0 && (
          <div className="table-scroll" aria-busy={list.isFetching || undefined}>
            <table className="ledger">
              <caption className="sr-only">Members, by name. Choose a member number to open the profile.</caption>
              <thead><tr><th scope="col">Member no.</th><th scope="col">Name</th><th scope="col">Type</th><th scope="col">Contact</th><th scope="col">Since</th><th scope="col">Status</th></tr></thead>
              <tbody>
                {list.data.members.map((m) => (
                  <tr key={m.id} className={selected === m.id ? "selected" : undefined} onClick={() => set("id", String(m.id))}>
                    <th scope="row"><button type="button" className="linklike mono" aria-current={selected === m.id || undefined} onClick={(e) => { e.stopPropagation(); set("id", String(m.id)); }}>{m.memberNo}</button></th>
                    <td>{m.fullName}{m.hasAccount && <span className="quiet sub"> · applied online</span>}</td>
                    <td>{m.membershipType}</td>
                    <td className="mono nowrap">{m.contactNumber ?? ""}</td>
                    <td className="mono nowrap">{m.membershipDate}</td>
                    <td><MemberMark s={m.status} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="quiet table-foot">{list.data.members.length} {list.data.members.length === 1 ? "member" : "members"}</p>
          </div>
        )}
      </div>
      {selected && <MemberPanel key={selected} id={selected} canManage={canManage} onClose={() => set("id", null)} />}
      {adding && <MemberForm onClose={() => setAdding(false)} onDone={(m) => { setAdding(false); setNotice(`${m.fullName} registered as ${m.memberNo}.`); set("id", String(m.id)); }} />}
    </div>
  );
}

/** Register (walk-in) or edit. A possible duplicate (same name + contact) is shown and needs a second, confirmed submit. */
function MemberForm({ member, onClose, onDone }: { member?: MemberRow; onClose: () => void; onDone: (m: MemberRow) => void }) {
  const qc = useQueryClient();
  const [operationKey] = useState(() => crypto.randomUUID());
  const [fields, setFields] = useState<Fields>({});
  const [err, setErr] = useState("");
  const [dups, setDups] = useState<{ memberNo: string; fullName: string; status: MemberStatus }[] | null>(null);
  const m = useMutation({
    mutationFn: (b: Record<string, unknown>) => member ? api<MemberRow>(`/members/${member.id}`, { method: "PUT", body: JSON.stringify(b) }) : post<MemberRow>("/members", b),
    onSuccess: (r) => { void qc.invalidateQueries({ queryKey: ["members"] }); void qc.invalidateQueries({ queryKey: ["member", r.id] }); onDone(r); },
    onError: (e) => {
      if (e instanceof ApiError && e.code === "possible_duplicate") { setDups(e.body.duplicates as typeof dups); setErr(""); return; }
      if (e instanceof ApiError && e.fields) setFields(e.fields);
      setErr(e instanceof ApiError && e.code === "validation" ? "" : e.message);
    },
  });
  return (
    <Dialog open wide title={member ? `Edit ${member.fullName}` : "Register member"} submitLabel={dups ? "Yes, register a different person" : member ? "Save changes" : "Register member"}
      busy={m.isPending} onClose={onClose} labelId="member-form"
      onSubmit={(f) => {
        const d = Object.fromEntries(new FormData(f)) as Record<string, string>;
        const fe: Fields = {};
        if ((d.fullName ?? "").trim().length < 2) fe.fullName = ["Enter the full name"];
        if (!d.membershipType) fe.membershipType = ["Choose a membership type"];
        if (d.contactNumber && !/^(09|\+639)\d{9}$/.test(d.contactNumber.trim())) fe.contactNumber = ["Use a valid PH mobile number, e.g. 09171234567"];
        setFields(fe); setErr("");
        if (Object.keys(fe).length) return;
        const body = { fullName: d.fullName, address: d.address, contactNumber: d.contactNumber, membershipType: d.membershipType, membershipDate: d.membershipDate || undefined };
        m.mutate(member ? { ...body, membershipDate: d.membershipDate } : { ...body, operationKey, confirmDuplicate: !!dups });
      }}>
      {err && <p className="notice danger" role="alert">{err}</p>}
      {dups && (
        <div className="notice attention" role="alert">
          <p>A member with the same name and contact number already exists:</p>
          <ul>{dups.map((x) => <li key={x.memberNo}><span className="mono">{x.memberNo}</span> {x.fullName} ({MEMBER_STATUS_LABELS[x.status]})</li>)}</ul>
          <p>If this is the same person, go back and open that profile instead.</p>
        </div>
      )}
      <Field label="Full name" name="fullName" required maxLength={120} defaultValue={member?.fullName} error={fields.fullName} data-autofocus onChange={() => setDups(null)} />
      <div className="form-grid">
        <SelectField label="Membership type" name="membershipType" options={MEMBERSHIP_TYPES} placeholder="Choose…" defaultValue={member?.membershipType ?? ""} error={fields.membershipType} />
        <Field label="Contact number (optional)" name="contactNumber" inputMode="tel" placeholder="09171234567" defaultValue={member?.contactNumber ?? ""} error={fields.contactNumber} onChange={() => setDups(null)} />
        <Field label="Member since" name="membershipDate" type="date" defaultValue={member?.membershipDate} required={!!member} error={fields.membershipDate} hint={member ? undefined : "Leave empty for today"} />
      </div>
      <TextArea label="Address (optional)" name="address" maxLength={300} defaultValue={member?.address ?? ""} error={fields.address} />
      {!member && <p className="quiet">A walk-in registration is Active at once. The member number is assigned automatically.</p>}
    </Dialog>
  );
}

function MemberPanel({ id, canManage, onClose }: { id: number; canManage: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const ref = useRef<HTMLElement>(null);
  const d = useQuery({ queryKey: ["member", id], queryFn: () => api<Detail>(`/members/${id}`) });
  const [editing, setEditing] = useState(false);
  const [deactivating, setDeactivating] = useState(false);
  const [fieldErr, setFieldErr] = useState<string[] | undefined>();
  const [msg, setMsg] = useState<{ tone: "ok" | "attention"; text: string } | null>(null);
  useEffect(() => { ref.current?.focus(); }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !editing && !deactivating) onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose, editing, deactivating]);
  const status = useMutation({
    mutationFn: (v: { to: "ACTIVE" | "INACTIVE"; reason?: string }) => post<MemberRow>(`/members/${id}/status`, v),
    onSuccess: (m, v) => { setDeactivating(false); void qc.invalidateQueries({ queryKey: ["members"] }); void d.refetch(); setMsg({ tone: "ok", text: `${m.fullName} is now ${MEMBER_STATUS_LABELS[v.to]}.` }); },
    onError: (e) => { if (e instanceof ApiError && e.fields?.reason) { setFieldErr(e.fields.reason); return; } setDeactivating(false); setMsg({ tone: "attention", text: e.message }); },
  });

  return (
    <>
      <div className="panel-scrim" aria-hidden="true" onClick={onClose} />
      <aside ref={ref} className="side-panel" aria-labelledby="mpanel-h" tabIndex={-1}>
        <div className="panel-head">
          <h2 id="mpanel-h">{d.data ? d.data.fullName : "Member"}</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close member profile"><X size={20} aria-hidden="true" /></button>
        </div>
        {d.isPending && <p role="status">Loading…</p>}
        {d.isError && <div role="alert" className="notice danger"><p>{d.error.message}</p><button className="btn ghost small" onClick={() => d.refetch()}>Try again</button></div>}
        {d.data && (() => {
          const m = d.data;
          return (
            <div className="panel-body">
              <PrintHead title={`Member profile: ${m.fullName}`} sub={m.memberNo} />
              <p className="panel-status"><MemberMark s={m.status} /> <span className="mono">{m.memberNo}</span></p>
              {msg && <p className={`notice ${msg.tone}`} role={msg.tone === "ok" ? "status" : "alert"}>{msg.text}</p>}
              <div className="panel-actions">
                {canManage && m.status === "PENDING" && <button className="btn" disabled={status.isPending} onClick={() => { setMsg(null); status.mutate({ to: "ACTIVE" }); }}>Approve application</button>}
                {canManage && m.status === "INACTIVE" && <button className="btn" disabled={status.isPending} onClick={() => { setMsg(null); status.mutate({ to: "ACTIVE" }); }}>Reactivate</button>}
                {canManage && <button className="btn ghost" onClick={() => setEditing(true)}>Edit</button>}
                {canManage && m.status !== "INACTIVE" && <button className="btn ghost danger-text" onClick={() => { setFieldErr(undefined); setDeactivating(true); }}>{m.status === "PENDING" ? "Decline…" : "Mark inactive…"}</button>}
                <button className="btn ghost" onClick={() => window.print()}><Printer size={18} aria-hidden="true" /> Print profile</button>
              </div>
              <dl className="kv">
                <div><dt>Type</dt><dd>{m.membershipType}</dd></div>
                <div><dt>Member since</dt><dd className="mono">{m.membershipDate}</dd></div>
                <div><dt>Contact</dt><dd>{m.contactNumber ? <a className="mono" href={`tel:${m.contactNumber}`}>{m.contactNumber}</a> : "—"}</dd></div>
                <div><dt>Address</dt><dd>{m.address ?? "—"}</dd></div>
                <div><dt>Source</dt><dd>{m.hasAccount ? "Applied online (customer account)" : "Walk-in registration"}</dd></div>
                {m.statusReason && <div><dt>Reason</dt><dd>{m.statusReason}</dd></div>}
              </dl>
              <h3 className="panel-sub">History</h3>
              <ol className="history">
                {m.history.map((h, i) => <li key={i}><span className="mono quiet">{formatDateTime(h.at)}</span><span>{h.actorName ?? "—"}</span><span className="history-reason">{h.summary}</span></li>)}
              </ol>
              {editing && <MemberForm member={m} onClose={() => setEditing(false)} onDone={() => { setEditing(false); void d.refetch(); setMsg({ tone: "ok", text: "Changes saved." }); }} />}
              <Dialog open={deactivating} danger title={m.status === "PENDING" ? `Decline ${m.fullName}'s application?` : `Mark ${m.fullName} inactive?`}
                submitLabel={m.status === "PENDING" ? "Decline application" : "Mark inactive"} busy={status.isPending} onClose={() => setDeactivating(false)}
                onSubmit={(f) => {
                  const reason = String(new FormData(f).get("reason") ?? "").trim();
                  if (!reason) { setFieldErr(["Give a reason. An applicant sees it."]); return; }
                  status.mutate({ to: "INACTIVE", reason });
                }}>
                <p>The record is kept, never deleted. {m.hasAccount ? "The applicant sees the reason in their account." : ""}</p>
                <TextArea label="Reason" name="reason" maxLength={300} error={fieldErr} data-autofocus />
              </Dialog>
            </div>
          );
        })()}
      </aside>
    </>
  );
}
