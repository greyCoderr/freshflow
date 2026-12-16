import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CUSTOMER_ONLY_PERMISSIONS, PERMISSION_GROUPS, type Permission, type RoleName } from "@freshflow/shared";
import { api, ApiError } from "../../lib/api";
import { PageHead } from "../../components/PageHead";

interface RoleRow { name: RoleName; label: string; users: number; locked: boolean; permissions: Permission[] }

/** Checklist editor, one role at a time. ADMIN is shown but locked (always everything). Changes apply on each user's next request. */
export function Roles() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["roles"], queryFn: () => api<{ roles: RoleRow[] }>("/roles") });
  const [roleName, setRoleName] = useState<RoleName>("SALES");
  const role = q.data?.roles.find((r) => r.name === roleName);
  const [draft, setDraft] = useState<Set<Permission>>(new Set());
  const [msg, setMsg] = useState<{ tone: "ok" | "danger"; text: string } | null>(null);
  useEffect(() => { if (role) setDraft(new Set(role.permissions)); }, [role]);
  const save = useMutation({
    mutationFn: () => api<{ added: Permission[]; removed: Permission[] }>(`/roles/${roleName}`, { method: "PUT", body: JSON.stringify({ permissions: [...draft] }) }),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: ["roles"] });
      setMsg({ tone: "ok", text: r.added.length || r.removed.length ? `Saved. ${role?.label} accounts get the change on their next click or page load.` : "Nothing changed." });
    },
    onError: (e) => setMsg({ tone: "danger", text: e instanceof ApiError ? e.message : "Could not save. Check your connection and try again." }),
  });
  const dirty = !!role && (role.permissions.length !== draft.size || role.permissions.some((p) => !draft.has(p)));
  const allowed = (p: Permission) => !role?.locked && (roleName === "CUSTOMER" ? CUSTOMER_ONLY_PERMISSIONS.includes(p) : !CUSTOMER_ONLY_PERMISSIONS.includes(p));

  return (
    <>
      <PageHead title="Roles & Permissions" />
      {q.isPending && <p role="status">Loading roles…</p>}
      {q.isError && <div role="alert" className="notice danger"><p>{q.error.message}</p><button className="btn ghost small" onClick={() => q.refetch()}>Try again</button></div>}
      {q.data && (
        <div className="roles-ws">
          <nav aria-label="Roles" className="roles-list">
            {q.data.roles.map((r) => (
              <button key={r.name} type="button" className={`roles-item${r.name === roleName ? " on" : ""}`} aria-current={r.name === roleName || undefined}
                onClick={() => { if (dirty && !window.confirm("Discard your unsaved changes?")) return; setMsg(null); setRoleName(r.name); }}>
                <span>{r.label}</span><span className="quiet mono">{r.users} {r.users === 1 ? "account" : "accounts"}</span>
              </button>
            ))}
          </nav>
          {role && (
            <form className="roles-edit" onSubmit={(e) => { e.preventDefault(); setMsg(null); save.mutate(); }} aria-labelledby="role-h">
              <h2 id="role-h">{role.label}</h2>
              {role.locked && <p className="notice attention">The Administrator role always has every permission, so it cannot lose access to this screen.</p>}
              {msg && <p className={`notice ${msg.tone}`} role={msg.tone === "ok" ? "status" : "alert"}>{msg.text}</p>}
              {PERMISSION_GROUPS.map((g) => (
                <fieldset key={g.area} className="perm-group">
                  <legend>{g.area}</legend>
                  {g.items.map((it) => {
                    const ok = allowed(it.code);
                    return (
                      <label key={it.code} className={`perm${ok ? "" : " off"}`}>
                        <input type="checkbox" checked={draft.has(it.code)} disabled={!ok || save.isPending}
                          onChange={(e) => setDraft((d) => { const n = new Set(d); if (e.target.checked) n.add(it.code); else n.delete(it.code); return n; })} />
                        <span>{it.label}</span><span className="mono quiet perm-code">{it.code}</span>
                      </label>
                    );
                  })}
                </fieldset>
              ))}
              {!role.locked && (
                <div className="row-actions sticky-actions">
                  <button className="btn" disabled={!dirty || save.isPending}>{save.isPending ? "Saving…" : "Save changes"}</button>
                  <button type="button" className="btn ghost" disabled={!dirty || save.isPending} onClick={() => { setDraft(new Set(role.permissions)); setMsg(null); }}>Undo changes</button>
                </div>
              )}
              <p className="quiet">Customer self-service permissions belong only to the Customer role. Every change is written to the audit log.</p>
            </form>
          )}
        </div>
      )}
    </>
  );
}
