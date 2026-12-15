import { useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { formatPeso, toCentavos } from "@freshflow/shared";
import { api, ApiError, post } from "../../lib/api";
import { PageHead } from "../../components/PageHead";
import { Field } from "../../components/Field";
import { Dialog, TextArea } from "../../components/Dialog";
import { StatusMark } from "../../components/StatusMark";

export interface AdminProduct {
  id: number; name: string; category: string; unit: string; description: string | null; imageUrl: string | null;
  priceCentavos: number; isActive: boolean; physical: number; reserved: number; available: number; reorderLevel: number; level: "OK" | "LOW" | "OUT";
}
type Fields = Record<string, string[] | undefined>;
const pesoInput = (c: number) => (c / 100).toFixed(2);

/**
 * Admin product catalog (product.manage). Add, edit, retire / restore. Never deletes.
 * Stock is not typed here: a new product starts at 0 and gets stock through Inventory > Stock In.
 * BFDC-TBD (08 #8): final products, categories, units and prices.
 */
export function Products() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["admin-products"], queryFn: () => api<AdminProduct[]>("/staff/products") });
  const [editing, setEditing] = useState<AdminProduct | "new" | null>(null);
  const [retiring, setRetiring] = useState<AdminProduct | null>(null);
  const [notice, setNotice] = useState("");
  const done = (t: string) => {
    setNotice(t); setEditing(null); setRetiring(null);
    for (const k of ["admin-products", "inventory", "products", "pos-products", "movement-options"]) void qc.invalidateQueries({ queryKey: [k] });
  };
  const restore = useMutation({
    mutationFn: (p: AdminProduct) => post<AdminProduct>(`/staff/products/${p.id}/restore`),
    onSuccess: (p) => done(`${p.name} is back in the shop and POS.`),
    onError: (e) => setNotice(e.message),
  });
  const categories = [...new Set((q.data ?? []).map((p) => p.category))].sort();

  return (
    <>
      <PageHead title="Products" action={<button className="btn" onClick={() => setEditing("new")}>Add product</button>} />
      <p className="quiet">Products here appear in the shop and POS. New products start at 0 stock. Add stock in <Link to="/staff/inventory">Inventory</Link> with Stock In.</p>
      {notice && <p className="notice ok" role="status">{notice}</p>}
      {q.isPending && <p role="status">Loading products…</p>}
      {q.isError && <div role="alert" className="notice danger"><p>{q.error.message}</p><button className="btn ghost small" onClick={() => q.refetch()}>Try again</button></div>}
      {q.data && q.data.length === 0 && <div className="empty-ledger"><p>No products yet. Add the first one.</p></div>}
      {q.data && q.data.length > 0 && (
        <div className="table-scroll">
          <table className="ledger">
            <thead><tr><th scope="col">Product</th><th scope="col">Category</th><th scope="col" className="num">Price</th><th scope="col" className="num">Available</th><th scope="col">Status</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
            <tbody>
              {q.data.map((p) => (
                <tr key={p.id} className={p.isActive ? undefined : "muted"}>
                  <th scope="row">{p.name}<br /><span className="quiet sub">{p.unit}</span></th>
                  <td>{p.category}</td>
                  <td className="num mono strong">{formatPeso(p.priceCentavos)}</td>
                  <td className="num mono">{p.available}</td>
                  <td>{!p.isActive ? <span className="quiet">Retired</span> : p.level === "OK" ? <span className="quiet">On sale</span> : <StatusMark status={p.level} />}</td>
                  <td className="actions"><div className="row-btns">
                    <button className="btn ghost small" onClick={() => setEditing(p)}>Edit<span className="sr-only"> {p.name}</span></button>
                    {p.isActive
                      ? <button className="btn ghost small" onClick={() => setRetiring(p)}>Retire<span className="sr-only"> {p.name}</span></button>
                      : <button className="btn small" disabled={restore.isPending} onClick={() => restore.mutate(p)}>Restore<span className="sr-only"> {p.name}</span></button>}
                  </div></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <datalist id="product-categories">{categories.map((c) => <option key={c} value={c} />)}</datalist>
      {editing && <ProductForm key={editing === "new" ? "new" : editing.id} product={editing === "new" ? null : editing} onClose={() => setEditing(null)} onDone={done} />}
      {retiring && <RetireProduct p={retiring} onClose={() => setRetiring(null)} onDone={done} />}
    </>
  );
}

function ProductForm({ product, onClose, onDone }: { product: AdminProduct | null; onClose: () => void; onDone: (t: string) => void }) {
  const [fields, setFields] = useState<Fields>({});
  const [err, setErr] = useState("");
  const m = useMutation({
    mutationFn: (b: Record<string, unknown>) => product
      ? api<AdminProduct>(`/staff/products/${product.id}`, { method: "PUT", body: JSON.stringify(b) })
      : post<AdminProduct>("/staff/products", b),
    onSuccess: (r) => onDone(product ? `${r.name} saved.` : `${r.name} added at ${formatPeso(r.priceCentavos)}. It shows in the shop as out of stock until you record Stock In.`),
    onError: (e) => { if (e instanceof ApiError && e.fields) setFields(e.fields); setErr(e instanceof ApiError && e.code === "validation" ? "" : e.message); },
  });
  return (
    <Dialog open wide title={product ? `Edit ${product.name}` : "Add product"} submitLabel={product ? "Save changes" : "Add product"} busy={m.isPending} onClose={onClose} labelId="prod-form"
      onSubmit={(f) => {
        const d = Object.fromEntries(new FormData(f)) as Record<string, string>;
        const fe: Fields = {};
        let priceCentavos = 0;
        try { priceCentavos = toCentavos((d.price ?? "").replace(/,/g, "")); } catch { fe.price = ["Enter a peso amount, e.g. 95 or 95.50"]; }
        if (!fe.price && priceCentavos < 1) fe.price = ["Enter a price above ₱0.00"];
        if ((d.name ?? "").trim().length < 2) fe.name = ["Enter the product name"];
        if ((d.category ?? "").trim().length < 2) fe.category = ["Enter a category"];
        if (!(d.unit ?? "").trim()) fe.unit = ["Enter the unit, e.g. 1 L bottle"];
        const reorder = d.reorderLevel ? Number(d.reorderLevel) : 0;
        if (!product && (!Number.isInteger(reorder) || reorder < 0)) fe.reorderLevel = ["Enter a whole number, 0 or more"];
        setFields(fe); setErr("");
        if (Object.keys(fe).length) return;
        const body: Record<string, unknown> = { name: d.name, category: d.category, unit: d.unit, description: d.description, imageUrl: d.imageUrl, priceCentavos };
        if (!product) body.reorderLevel = reorder;
        m.mutate(body);
      }}>
      {err && <p className="notice danger" role="alert">{err}</p>}
      <Field label="Name" name="name" required maxLength={100} defaultValue={product?.name} error={fields.name} data-autofocus />
      <div className="form-grid">
        <Field label="Category" name="category" required maxLength={60} list="product-categories" placeholder="Dairy" defaultValue={product?.category} error={fields.category} />
        <Field label="Unit" name="unit" required maxLength={20} placeholder="1 L bottle" defaultValue={product?.unit} error={fields.unit} />
        <Field label="Price (₱)" name="price" required inputMode="decimal" placeholder="95.00" defaultValue={product ? pesoInput(product.priceCentavos) : undefined}
          error={fields.price ?? fields.priceCentavos} hint={product ? "Orders already placed keep their old price." : undefined} />
        {!product && <Field label="Reorder level" name="reorderLevel" inputMode="numeric" placeholder="0" error={fields.reorderLevel} hint="Inventory flags it Low at or below this." />}
      </div>
      <TextArea label="Description (optional)" name="description" maxLength={400} defaultValue={product?.description ?? ""} error={fields.description} />
      <Field label="Photo link (optional)" name="imageUrl" maxLength={300} placeholder="https://… or /images/milk.jpg" defaultValue={product?.imageUrl ?? ""} error={fields.imageUrl} />
      {!product && <p className="quiet">Stock starts at 0. Record the first batch in Inventory with Stock In.</p>}
    </Dialog>
  );
}

function RetireProduct({ p, onClose, onDone }: { p: AdminProduct; onClose: () => void; onDone: (t: string) => void }) {
  const [err, setErr] = useState("");
  const m = useMutation({
    mutationFn: () => post<AdminProduct>(`/staff/products/${p.id}/retire`),
    onSuccess: (r) => onDone(`${r.name} retired. It no longer shows in the shop or POS. You can restore it any time.`),
    onError: (e) => setErr(e.message),
  });
  return (
    <Dialog open danger title={`Retire ${p.name}?`} submitLabel="Retire product" busy={m.isPending} onClose={onClose} labelId="prod-retire" onSubmit={() => m.mutate()}>
      {err && <p className="notice danger" role="alert">{err}</p>}
      <p>Customers and the POS will stop seeing it. Orders already placed carry on, and its history and stock stay. Nothing is deleted.</p>
      {p.reserved > 0 && <p className="notice">{p.reserved} {p.unit} are reserved by open orders. Those orders can still be completed.</p>}
    </Dialog>
  );
}
