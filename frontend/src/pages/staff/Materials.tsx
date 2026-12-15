import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, ApiError, post } from "../../lib/api";
import { useSession } from "../../lib/session";
import { formatDateTime } from "../../lib/format";
import { PageHead } from "../../components/PageHead";
import { Field } from "../../components/Field";
import { Dialog, TextArea } from "../../components/Dialog";
import { StatusMark } from "../../components/StatusMark";

interface Material { id: number; name: string; unit: string; quantity: string; reorderLevel: string; level: "OK" | "LOW" | "OUT"; lastReceived: string | null }
interface MatMove { id: number; direction: "IN" | "OUT"; quantity: string; reason: string; reference: string | null; actorName: string | null; createdAt: string }
const trim = (s: string) => s.replace(/\.?0+$/, "");

/** Raw materials (BFDC-TBD 08 #11): starts empty; quantities change only through IN / OUT entries with a reason. */
export function Materials() {
  const s = useSession();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["materials"], queryFn: () => api<Material[]>("/materials") });
  const [adding, setAdding] = useState(false);
  const [move, setMove] = useState<{ m: Material; direction: "IN" | "OUT" } | null>(null);
  const [history, setHistory] = useState<Material | null>(null);
  const [notice, setNotice] = useState("");
  const canIn = s.can("inventory.stock_in"), canOut = s.can("inventory.adjust");
  const refresh = (t: string) => { setNotice(t); setAdding(false); setMove(null); void qc.invalidateQueries({ queryKey: ["materials"] }); void qc.invalidateQueries({ queryKey: ["material-moves"] }); };

  return (
    <>
      <PageHead title="Raw Materials" action={canIn && <button className="btn" onClick={() => setAdding(true)}>Add raw material</button>} />
      {notice && <p className="notice ok" role="status">{notice}</p>}
      {q.isPending && <p role="status">Loading raw materials…</p>}
      {q.isError && <div role="alert" className="notice danger"><p>{q.error.message}</p><button className="btn ghost small" onClick={() => q.refetch()}>Try again</button></div>}
      {q.data && q.data.length === 0 && <div className="empty-ledger"><p>No raw materials yet. {canIn ? "Add the first one, then record deliveries as Receive." : "Plant staff add them here."}</p></div>}
      {q.data && q.data.length > 0 && (
        <div className="table-scroll">
          <table className="ledger">
            <thead><tr><th scope="col">Material</th><th scope="col" className="num">On hand</th><th scope="col" className="num">Reorder at</th><th scope="col">Level</th><th scope="col">Last received</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
            <tbody>
              {q.data.map((m) => (
                <tr key={m.id}>
                  <th scope="row">{m.name}</th>
                  <td className="num mono strong">{trim(m.quantity)} {m.unit}</td>
                  <td className="num mono">{trim(m.reorderLevel)} {m.unit}</td>
                  <td>{m.level === "OK" ? <span className="quiet">OK</span> : <StatusMark status={m.level} />}</td>
                  <td className="mono">{m.lastReceived ?? "—"}</td>
                  <td className="actions"><div className="row-btns">
                    {canIn && <button className="btn small" onClick={() => setMove({ m, direction: "IN" })}>Receive<span className="sr-only"> {m.name}</span></button>}
                    {canOut && <button className="btn ghost small" onClick={() => setMove({ m, direction: "OUT" })}>Use / remove<span className="sr-only"> {m.name}</span></button>}
                    <button className="btn ghost small" onClick={() => setHistory(m)}>History<span className="sr-only"> of {m.name}</span></button>
                  </div></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {history && <MaterialHistory m={history} onClose={() => setHistory(null)} />}
      {adding && <AddMaterial onClose={() => setAdding(false)} onDone={refresh} />}
      {move && <MoveMaterial key={`${move.m.id}${move.direction}`} m={move.m} direction={move.direction} onClose={() => setMove(null)} onDone={refresh} />}
    </>
  );
}

function AddMaterial({ onClose, onDone }: { onClose: () => void; onDone: (t: string) => void }) {
  const [fields, setFields] = useState<Record<string, string[] | undefined>>({});
  const m = useMutation({
    mutationFn: (b: Record<string, string>) => post<Material>("/materials", b),
    onSuccess: (r) => onDone(`${r.name} added at 0 ${r.unit}. Record the first delivery with Receive.`),
    onError: (e) => setFields(e instanceof ApiError && e.fields ? e.fields : { name: [e.message] }),
  });
  return (
    <Dialog open title="Add raw material" submitLabel="Add material" busy={m.isPending} onClose={onClose} labelId="mat-add"
      onSubmit={(f) => { const d = Object.fromEntries(new FormData(f)) as Record<string, string>; m.mutate({ name: d.name ?? "", unit: d.unit ?? "", reorderLevel: d.reorderLevel || "0" }); }}>
      <Field label="Name" name="name" required maxLength={100} error={fields.name} data-autofocus />
      <div className="form-grid">
        <Field label="Unit" name="unit" required maxLength={20} placeholder="kg, L, pcs" error={fields.unit} />
        <Field label="Reorder level" name="reorderLevel" inputMode="decimal" placeholder="0" error={fields.reorderLevel} />
      </div>
    </Dialog>
  );
}

function MoveMaterial({ m, direction, onClose, onDone }: { m: Material; direction: "IN" | "OUT"; onClose: () => void; onDone: (t: string) => void }) {
  const [operationKey] = useState(() => crypto.randomUUID());
  const [fields, setFields] = useState<Record<string, string[] | undefined>>({});
  const [err, setErr] = useState("");
  const mu = useMutation({
    mutationFn: (b: Record<string, unknown>) => post<{ material: Material }>(`/materials/${m.id}/movement`, b),
    onSuccess: (r) => onDone(`${r.material.name}: on hand is now ${trim(r.material.quantity)} ${r.material.unit}.`),
    onError: (e) => { if (e instanceof ApiError && e.fields) setFields(e.fields); setErr(e instanceof ApiError && e.code !== "validation" ? e.message : ""); },
  });
  return (
    <Dialog open title={`${direction === "IN" ? "Receive" : "Use or remove"}: ${m.name}`} submitLabel={direction === "IN" ? "Record receipt" : "Record use"} busy={mu.isPending} onClose={onClose} labelId="mat-move"
      onSubmit={(f) => {
        const d = Object.fromEntries(new FormData(f)) as Record<string, string>;
        const fe: Record<string, string[]> = {};
        if (!/^\d{1,9}(\.\d{1,3})?$/.test(d.quantity ?? "") || Number(d.quantity) <= 0) fe.quantity = ["Enter a number above 0, up to 3 decimals"];
        else if (direction === "OUT" && Number(d.quantity) > Number(m.quantity)) fe.quantity = [`At most ${trim(m.quantity)} ${m.unit}`];
        if ((d.reason ?? "").trim().length < 3) fe.reason = ["Say why, in a few words"];
        setFields(fe); setErr("");
        if (!Object.keys(fe).length) mu.mutate({ operationKey, direction, quantity: d.quantity, reason: d.reason, reference: d.reference || undefined });
      }}>
      <p className="dlg-figures mono">On hand {trim(m.quantity)} {m.unit}</p>
      {err && <p className="notice danger" role="alert">{err}</p>}
      <div className="form-grid">
        <Field label={`Quantity (${m.unit})`} name="quantity" inputMode="decimal" required error={fields.quantity} data-autofocus />
        <Field label="Reference (optional)" name="reference" maxLength={40} error={fields.reference} />
      </div>
      <TextArea label="Reason" name="reason" maxLength={300} error={fields.reason} hint={direction === "IN" ? "e.g. Delivery from member farm" : "e.g. Used in batch 12"} />
    </Dialog>
  );
}

function MaterialHistory({ m, onClose }: { m: Material; onClose: () => void }) {
  const q = useQuery({ queryKey: ["material-moves", m.id], queryFn: () => api<MatMove[]>(`/materials/${m.id}/movements`) });
  return (
    <section className="ruled-section" aria-labelledby="mh-h">
      <div className="section-head"><h2 id="mh-h">History: {m.name}</h2><button className="btn ghost small" onClick={onClose}>Close history</button></div>
      {q.isPending && <p role="status">Loading…</p>}
      {q.data && q.data.length === 0 && <p className="quiet">No entries yet.</p>}
      {q.data && q.data.length > 0 && (
        <div className="table-scroll"><table className="ledger compact">
          <thead><tr><th scope="col">When</th><th scope="col" className="num">Change</th><th scope="col">Reason</th><th scope="col">Reference</th><th scope="col">By</th></tr></thead>
          <tbody>{q.data.map((x) => (
            <tr key={x.id}><td className="mono nowrap">{formatDateTime(x.createdAt)}</td><td className={`num mono delta ${x.direction === "IN" ? "pos" : "neg"}`}>{x.direction === "IN" ? "+" : "−"}{trim(x.quantity)} {m.unit}</td><td>{x.reason}</td><td className="mono">{x.reference ?? ""}</td><td>{x.actorName ?? ""}</td></tr>
          ))}</tbody>
        </table></div>
      )}
    </section>
  );
}
