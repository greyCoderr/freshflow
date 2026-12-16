import { useState } from "react";
import { useSearchParams } from "react-router-dom";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ROLE_LABELS, ROLES, type RoleName } from "@freshflow/shared";
import { api, ApiError, post } from "../../lib/api";
import { useSession } from "../../lib/session";
import { PageHead } from "../../components/PageHead";
import { Field } from "../../components/Field";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { Dialog } from "../../components/Dialog";
import { SelectField } from "../../components/SelectField";

interface UserRow { id: number; fullName: string; email: string; username: string | null; role: RoleName; status: "ACTIVE" | "INACTIVE"; mustChangePassword: boolean; createdAt: string }
const STAFF_ROLES: RoleName[] = ["SALES", "PLANT_STAFF", "MEMBERSHIP_HR", "ADMIN"];
const fmtDate = (iso: string) => new Date(iso).toLocaleDateString("en-PH", { month: "short", day: "numeric", year: "numeric" });

/** Accounts: list with filters, add staff, change role, reset to the temporary password, deactivate / activate. Passwords are never shown. */
export function Users() {
  const qc = useQueryClient();
  const me = useSession().user!;
  const [params, setParams] = useSearchParams();
  const fRole = params.get("role") ?? "", fStatus = params.get("status") ?? "", fq = params.get("q") ?? "";
  const [search, setSearch] = useState(fq);
  const qs = new URLSearchParams(Object.entries({ role: fRole, status: fStatus, q: fq }).filter(([, v]) => v));
  const q = useQuery({ queryKey: ["users", fRole, fStatus, fq], queryFn: () => api<UserRow[]>(`/users?${qs}`), placeholderData: keepPreviousData });
  const setF = (k: string, v: string) => setParams((p) => { const n = new URLSearchParams(p); if (v) n.set(k, v); else n.delete(k); return n; }, { replace: true });
  const [resetting, setResetting] = useState<UserRow | null>(null);
  const [roleFor, setRoleFor] = useState<UserRow | null>(null);
  const [roleErr, setRoleErr] = useState<string[] | undefined>();
  const [adding, setAdding] = useState(false);
  const [fields, setFields] = useState<Record<string, string[] | undefined>>({});
  const [formErr, setFormErr] = useState("");
  const [notice, setNotice] = useState("");
  const [target, setTarget] = useState<UserRow | null>(null);

  const create = useMutation({
    mutationFn: (d: Record<string, string>) => post<UserRow>("/users", d),
    onSuccess: (u) => {
      setAdding(false); setFields({}); setFormErr("");
      setNotice(`Account for ${u.fullName} created. They sign in with the temporary password from the server settings and must choose their own right away.`);
      void qc.invalidateQueries({ queryKey: ["users"] });
    },
    onError: (x) => { if (x instanceof ApiError) { setFields(x.fields ?? {}); setFormErr(x.fields ? "" : x.message); } },
  });
  const toggle = useMutation({
    mutationFn: (u: UserRow) => post(`/users/${u.id}/${u.status === "ACTIVE" ? "deactivate" : "activate"}`),
    onSuccess: (_d, u) => {
      setTarget(null);
      setNotice(u.status === "ACTIVE" ? `${u.fullName} is deactivated and signed out everywhere. Their past records stay.` : `${u.fullName} can sign in again.`);
      void qc.invalidateQueries({ queryKey: ["users"] });
    },
    onError: (x) => { setTarget(null); setNotice(x instanceof ApiError ? x.message : "Could not change the account."); },
  });

  const reset = useMutation({
    mutationFn: (u: UserRow) => post(`/users/${u.id}/reset-password`),
    onSuccess: (_d, u) => { setResetting(null); setNotice(`${u.fullName} now has the temporary password and is signed out everywhere. Give them the temporary password in person; they must choose a new one at sign-in.`); void qc.invalidateQueries({ queryKey: ["users"] }); },
    onError: (x) => { setResetting(null); setNotice(x instanceof ApiError ? x.message : "Could not reset the password."); },
  });
  const changeRole = useMutation({
    mutationFn: (v: { u: UserRow; role: RoleName }) => post(`/users/${v.u.id}/role`, { role: v.role }),
    onSuccess: (_d, v) => { setRoleFor(null); setNotice(`${v.u.fullName} is now ${ROLE_LABELS[v.role]}. They were signed out and see the new screens at their next sign-in.`); void qc.invalidateQueries({ queryKey: ["users"] }); },
    onError: (x) => { if (x instanceof ApiError && x.fields?.role) { setRoleErr(x.fields.role); return; } setRoleFor(null); setNotice(x instanceof ApiError ? x.message : "Could not change the role."); },
  });

  function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    const d: Record<string, string> = { fullName: f.fullName ?? "", email: f.email ?? "", role: f.role ?? "" };
    if (f.username?.trim()) d.username = f.username.trim();
    create.mutate(d);
  }

  return (
    <>
      <PageHead title="Users" action={!adding && <button className="btn" onClick={() => { setAdding(true); setNotice(""); }}>Add staff account</button>} />
      {notice && <p className="notice ok" role="status">{notice}</p>}

      {adding && (
        <section className="ruled-section" aria-labelledby="add-h">
          <h2 id="add-h">New staff account</h2>
          <form onSubmit={submit} noValidate className="form-grid">
            <Field label="Full name" name="fullName" required error={fields.fullName} />
            <Field label="Email" name="email" type="email" required error={fields.email} />
            <Field label="Username (optional)" name="username" autoComplete="off" error={fields.username} />
            <div className="field">
              <label htmlFor="role">Role</label>
              <select id="role" name="role" required defaultValue="SALES">
                {STAFF_ROLES.map((r) => <option key={r} value={r}>{ROLE_LABELS[r]}</option>)}
              </select>
            </div>
            <p className="hint span-2">No password is entered here. The account gets the temporary password and must change it at first sign-in.</p>
            {formErr && <p role="alert" className="notice danger span-2">{formErr}</p>}
            <div className="span-2 row-actions">
              <button className="btn" disabled={create.isPending}>{create.isPending ? "Creating…" : "Create account"}</button>
              <button type="button" className="btn ghost" onClick={() => setAdding(false)}>Cancel</button>
            </div>
          </form>
        </section>
      )}

      <div className="filters" role="search">
        <div className="seg" role="group" aria-label="Account status">
          {([["", "All"], ["ACTIVE", "Active"], ["INACTIVE", "Inactive"]] as const).map(([v, l]) => (
            <button key={v} type="button" className={`seg-btn${fStatus === v ? " on" : ""}`} aria-pressed={fStatus === v} onClick={() => setF("status", v)}>{l}</button>
          ))}
        </div>
        <label className="sr-only" htmlFor="u-role">Filter by role</label>
        <select id="u-role" className="input slim" value={fRole} onChange={(e) => setF("role", e.target.value)}>
          <option value="">All roles</option>
          {ROLES.map((r) => <option key={r} value={r}>{ROLE_LABELS[r]}</option>)}
        </select>
        <form className="search" onSubmit={(e) => { e.preventDefault(); setF("q", search.trim()); }}>
          <label htmlFor="user-search" className="sr-only">Search by name, email or username</label>
          <input id="user-search" type="search" value={search} onChange={(e) => { setSearch(e.target.value); if (!e.target.value) setF("q", ""); }} placeholder="Name, email or username" />
          <button className="btn ghost">Search</button>
        </form>
      </div>
      {q.isPending && <p role="status">Loading accounts…</p>}
      {q.data && q.data.length === 0 && <div className="empty-ledger"><p>No accounts match these filters.</p><button className="btn ghost" onClick={() => { setSearch(""); setParams(new URLSearchParams()); }}>Clear filters</button></div>}
      {q.isError && <div role="alert"><p>{q.error.message}</p><button className="btn ghost" onClick={() => q.refetch()}>Try again</button></div>}
      {q.data && q.data.length > 0 && (
        <div className="table-scroll" aria-busy={q.isFetching || undefined}>
          <table className="ledger">
            <thead><tr><th scope="col">Name</th><th scope="col">Email / username</th><th scope="col">Role</th><th scope="col">Status</th><th scope="col">Since</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
            <tbody>
              {q.data.map((u) => (
                <tr key={u.id}>
                  <th scope="row">{u.fullName}</th>
                  <td>{u.email}{u.username && <><br /><span className="mono quiet">{u.username}</span></>}</td>
                  <td>{ROLE_LABELS[u.role]}</td>
                  <td>
                    <span className={`mark ${u.status === "ACTIVE" ? "mark-active" : "mark-ended"}`}><span aria-hidden="true">{u.status === "ACTIVE" ? "●" : "✕"}</span> {u.status === "ACTIVE" ? "Active" : "Inactive"}</span>
                    {u.mustChangePassword && <span className="mark mark-quiet tag-gap">Temporary password</span>}
                  </td>
                  <td className="mono nowrap">{fmtDate(u.createdAt)}</td>
                  <td className="actions">
                    {u.id === me.id ? <span className="quiet">You</span> : (
                      <div className="row-actions">
                        {u.role !== "CUSTOMER" && <button className="btn ghost small" onClick={() => { setRoleErr(undefined); setRoleFor(u); }} aria-label={`Change role of ${u.fullName}`}>Role…</button>}
                        <button className="btn ghost small" onClick={() => setResetting(u)} aria-label={`Reset password of ${u.fullName}`}>Reset password</button>
                        <button className="btn ghost small" onClick={() => setTarget(u)}>{u.status === "ACTIVE" ? "Deactivate" : "Activate"}</button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <ConfirmDialog open={!!target} title={target?.status === "ACTIVE" ? `Deactivate ${target?.fullName}?` : `Activate ${target?.fullName}?`}
        confirmLabel={target?.status === "ACTIVE" ? "Deactivate" : "Activate"} danger={target?.status === "ACTIVE"} busy={toggle.isPending}
        onCancel={() => setTarget(null)} onConfirm={() => target && toggle.mutate(target)}>
        {target?.status === "ACTIVE"
          ? <p>They are signed out at once and cannot sign in. Orders, sales and records they made are kept.</p>
          : <p>They can sign in again with their current password.</p>}
      </ConfirmDialog>
      <ConfirmDialog open={!!resetting} title={`Reset the password of ${resetting?.fullName}?`} confirmLabel="Reset password" danger busy={reset.isPending}
        onCancel={() => setResetting(null)} onConfirm={() => resetting && reset.mutate(resetting)}>
        <p>Their password changes to the temporary password from the server settings, they are signed out everywhere, and they must choose a new password at their next sign-in. Nobody, including you, can see their old or new password.</p>
      </ConfirmDialog>

      <Dialog open={!!roleFor} title={`Change the role of ${roleFor?.fullName ?? ""}`} submitLabel="Change role" busy={changeRole.isPending} onClose={() => setRoleFor(null)} labelId="role-dlg"
        onSubmit={(f) => { const role = String(new FormData(f).get("role")) as RoleName; if (roleFor) changeRole.mutate({ u: roleFor, role }); }}>
        {roleFor && <SelectField label="New role" name="role" defaultValue={roleFor.role} error={roleErr} data-autofocus options={STAFF_ROLES.map((r) => ({ value: r, label: ROLE_LABELS[r] }))} />}
        <p className="quiet">They are signed out and get the new role's screens when they sign in again. The last active administrator cannot be changed.</p>
      </Dialog>
    </>
  );
}
