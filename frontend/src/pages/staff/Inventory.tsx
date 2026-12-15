import { useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { MOVEMENT_LABELS, type MovementType } from "@freshflow/shared";
import { api, ApiError, post } from "../../lib/api";
import { useSession } from "../../lib/session";
import { formatDateTime } from "../../lib/format";
import { PageHead } from "../../components/PageHead";
import { StockBar } from "../../components/StockBar";
import { Field } from "../../components/Field";
import { Dialog, TextArea } from "../../components/Dialog";

export interface InvRow { productId: number; name: string; category: string; unit: string; isActive: boolean; physical: number; reserved: number; available: number; reorderLevel: number; level: "OK" | "LOW" | "OUT"; updatedAt: string | null }
interface ChangeRes { movement: { type: MovementType; quantity: number; reference: string }; row: InvRow; replayed: boolean }
type Mode = { kind: "in" | "adjust" | "reorder"; row: InvRow } | null;

/** 07 §8 Inventory: ledger with jar bar. Stock In and Adjust open a dialog; stock numbers are never edited inline. */
export function Inventory() {
  const s = useSession();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["inventory"], queryFn: () => api<InvRow[]>("/inventory"), refetchInterval: 60_000 });
  const [mode, setMode] = useState<Mode>(null);
  const [notice, setNotice] = useState("");
  const [filter, setFilter] = useState<"all" | "attention">("all");
  const canIn = s.can("inventory.stock_in"), canAdjust = s.can("inventory.adjust");

  const done = (text: string) => { setMode(null); setNotice(text); void qc.invalidateQueries({ queryKey: ["inventory"] }); void qc.invalidateQueries({ queryKey: ["movements"] }); void qc.invalidateQueries({ queryKey: ["products"] }); };
  const rows = q.data?.filter((r) => filter === "all" || r.level !== "OK") ?? [];
  const attention = q.data?.filter((r) => r.level !== "OK").length ?? 0;

  return (
    <>
      <PageHead title="Inventory" action={<Link to="/staff/movements" className="btn ghost">Stock movements</Link>} />
      {notice && <p className="notice ok" role="status">{notice}</p>}
      <div className="filters">
        <div className="seg" role="group" aria-label="Show">
          <button type="button" className={`seg-btn${filter === "all" ? " on" : ""}`} aria-pressed={filter === "all"} onClick={() => setFilter("all")}>All products</button>
          <button type="button" className={`seg-btn${filter === "attention" ? " on" : ""}`} aria-pressed={filter === "attention"} onClick={() => setFilter("attention")}>
            Low or out {attention > 0 && <span className="seg-count mono">{attention}</span>}
          </button>
        </div>
        <p className="quiet small-print">Available = on hand − reserved for customer orders.</p>
      </div>
      {q.isPending && <p role="status">Loading stock…</p>}
      {q.isError && <div role="alert" className="notice danger"><p>{q.error.message}</p><button className="btn ghost small" onClick={() => q.refetch()}>Try again</button></div>}
      {q.data && rows.length === 0 && <div className="empty-ledger"><p>{filter === "attention" ? "Nothing is low or out of stock." : "No products yet."}</p></div>}
      {rows.length > 0 && (
        <div className="table-scroll">
          <table className="ledger inv">
            <thead><tr>
              <th scope="col">Product</th><th scope="col" className="num">On hand</th><th scope="col" className="num">Reserved</th><th scope="col" className="num">Available</th>
              <th scope="col">Level</th><th scope="col" className="num">Reorder at</th><th scope="col"><span className="sr-only">Actions</span></th>
            </tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.productId}>
                  <th scope="row">{r.name}<br /><span className="quiet sub">{r.unit}{!r.isActive && " · no longer sold"}</span></th>
                  <td className="num mono">{r.physical}</td>
                  <td className="num mono">{r.reserved}</td>
                  <td className="num mono strong">{r.available}</td>
                  <td><StockBar available={r.available} physical={r.physical} reorderLevel={r.reorderLevel} /></td>
                  <td className="num mono">{r.reorderLevel}</td>
                  <td className="actions"><div className="row-btns">
                    {canIn && r.isActive && <button className="btn small" onClick={() => setMode({ kind: "in", row: r })}>Stock in<span className="sr-only"> {r.name}</span></button>}
                    {canAdjust && <button className="btn ghost small" onClick={() => setMode({ kind: "adjust", row: r })}>Adjust<span className="sr-only"> {r.name}</span></button>}
                    {canAdjust && <button className="btn ghost small" onClick={() => setMode({ kind: "reorder", row: r })}>Reorder level<span className="sr-only"> for {r.name}</span></button>}
                  </div></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {mode && (mode.kind === "reorder"
        ? <ReorderDialog key={`r${mode.row.productId}`} row={mode.row} onClose={() => setMode(null)} onDone={done} />
        : <StockDialog key={`${mode.kind}${mode.row.productId}`} kind={mode.kind} row={mode.row} onClose={() => setMode(null)} onDone={done} />)}
    </>
  );
}

function StockDialog({ kind, row, onClose, onDone }: { kind: "in" | "adjust"; row: InvRow; onClose: () => void; onDone: (t: string) => void }) {
  // One key per dialog: pressing Save again after a timeout cannot record the movement twice.
  const [operationKey] = useState(() => crypto.randomUUID());
  const [direction, setDirection] = useState<"IN" | "OUT">("OUT");
  const [fields, setFields] = useState<Record<string, string[] | undefined>>({});
  const [err, setErr] = useState("");
  const maxOut = row.physical - row.reserved;
  const m = useMutation({
    mutationFn: (body: Record<string, unknown>) => post<ChangeRes>(kind === "in" ? "/inventory/stock-in" : "/inventory/adjust", body),
    onSuccess: (r) => onDone(`${MOVEMENT_LABELS[r.movement.type]} of ${r.movement.quantity} for ${r.row.name} recorded (${r.movement.reference}). On hand is now ${r.row.physical}.`),
    onError: (e) => { if (e instanceof ApiError && e.fields) setFields(e.fields); setErr(e instanceof ApiError && e.code !== "validation" ? e.message : e instanceof ApiError ? "" : "Could not save. Check your connection and press Save again."); },
  });
  return (
    <Dialog open title={kind === "in" ? `Stock in: ${row.name}` : `Adjust stock: ${row.name}`} submitLabel={kind === "in" ? "Record stock in" : "Record adjustment"}
      busy={m.isPending} onClose={onClose} wide labelId="stock-dlg"
      onSubmit={(f) => {
        const d = Object.fromEntries(new FormData(f)) as Record<string, string>;
        const quantity = Number(d.quantity);
        const fe: Record<string, string[]> = {};
        if (!Number.isInteger(quantity) || quantity <= 0) fe.quantity = ["Enter a whole number, at least 1"];
        else if (kind === "adjust" && direction === "OUT" && quantity > maxOut) fe.quantity = [`At most ${Math.max(0, maxOut)}: ${row.reserved} are reserved for customer orders`];
        if ((d.reason ?? "").trim().length < 3) fe.reason = ["Say why, in a few words"];
        if (!d.confirm) fe.confirm = ["Tick the box to confirm"];
        setFields(fe); setErr("");
        if (Object.keys(fe).length) return;
        m.mutate({ operationKey, productId: row.productId, quantity, reason: d.reason, reference: d.reference || undefined, confirm: true, ...(kind === "adjust" ? { direction } : {}) });
      }}>
      <p className="dlg-figures mono">On hand {row.physical} · Reserved {row.reserved} · Available {row.available}</p>
      {err && <p className="notice danger" role="alert">{err}</p>}
      {kind === "adjust" && (
        <fieldset className="radio-row">
          <legend>Direction</legend>
          <label><input type="radio" name="direction" value="OUT" checked={direction === "OUT"} onChange={() => setDirection("OUT")} /> Take out (spoiled, broken, count lower)</label>
          <label><input type="radio" name="direction" value="IN" checked={direction === "IN"} onChange={() => setDirection("IN")} /> Add (count higher)</label>
        </fieldset>
      )}
      <div className="form-grid">
        <Field label={`Quantity (${row.unit})`} name="quantity" type="number" inputMode="numeric" min={1} step={1} required error={fields.quantity} data-autofocus
          hint={kind === "adjust" && direction === "OUT" ? `You can take out at most ${Math.max(0, maxOut)}.` : undefined} />
        <Field label="Reference (optional)" name="reference" maxLength={40} error={fields.reference} hint={kind === "in" ? "Delivery or batch no. Left blank, one is made for you." : "Count sheet no. Left blank, one is made for you."} />
      </div>
      <TextArea label="Reason" name="reason" maxLength={300} error={fields.reason} />
      <div className="field check">
        <label><input type="checkbox" name="confirm" value="1" aria-invalid={fields.confirm ? true : undefined} /> I counted this and it is correct. It goes into the stock movement ledger and cannot be edited.</label>
        {fields.confirm && <span className="err">{fields.confirm[0]}</span>}
      </div>
    </Dialog>
  );
}

function ReorderDialog({ row, onClose, onDone }: { row: InvRow; onClose: () => void; onDone: (t: string) => void }) {
  const [err, setErr] = useState<string[] | undefined>();
  const m = useMutation({
    mutationFn: (reorderLevel: number) => api<InvRow>(`/inventory/${row.productId}/reorder-level`, { method: "PUT", body: JSON.stringify({ reorderLevel }) }),
    onSuccess: (r) => onDone(`${r.name} now shows Low at ${r.reorderLevel} or fewer available.`),
    onError: (e) => setErr([e.message]),
  });
  return (
    <Dialog open title={`Reorder level: ${row.name}`} submitLabel="Save level" busy={m.isPending} onClose={onClose} labelId="reorder-dlg"
      onSubmit={(f) => {
        const n = Number(new FormData(f).get("reorderLevel"));
        if (!Number.isInteger(n) || n < 0) { setErr(["Enter a whole number, 0 or more"]); return; }
        m.mutate(n);
      }}>
      <p>The product is marked Low when available stock is at or below this number. It does not change stock.</p>
      <Field label="Reorder level" name="reorderLevel" type="number" min={0} step={1} defaultValue={row.reorderLevel} error={err} data-autofocus />
    </Dialog>
  );
}

export const fmtWhen = formatDateTime;
