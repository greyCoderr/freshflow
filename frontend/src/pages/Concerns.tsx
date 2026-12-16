import { useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CONCERN_STATUS_LABELS, type ConcernStatus } from "@freshflow/shared";
import { api, ApiError, post } from "../lib/api";
import { useMyOrders } from "../lib/orders";
import { formatDateTime } from "../lib/format";
import { StatusMark } from "../components/StatusMark";
import { Field } from "../components/Field";
import { TextArea } from "../components/Dialog";

interface ConcernRow { id: number; ref: string; kind: "FEEDBACK" | "CONCERN"; kindLabel: string; subject: string; status: ConcernStatus; orderNo: string | null; createdAt: string; updatedAt: string; replies: number }
interface ConcernFull {
  id: number; ref: string; kind: "FEEDBACK" | "CONCERN"; kindLabel: string; subject: string; message: string; status: ConcernStatus; orderNo: string | null;
  createdAt: string; canReply: boolean; thread: { id: number; fromCustomer: boolean; author: string; message: string; at: string }[];
}
type Fields = Record<string, string[] | undefined>;

const STATUS_HELP: Record<ConcernStatus, string> = {
  OPEN: "BFDC has your message and will look at it.",
  IN_REVIEW: "BFDC is looking into it.",
  RESPONDED: "BFDC replied. Reply below if you need to add something.",
  RESOLVED: "This is resolved. Send a new message if you need more help.",
};

/** Feedback & Concerns: the customer's own messages to BFDC, newest activity first, plus the form to send one. */
export function Concerns() {
  const [params] = useSearchParams();
  const q = useQuery({ queryKey: ["concerns"], queryFn: () => api<ConcernRow[]>("/concerns") });
  const [writing, setWriting] = useState(!!params.get("order"));
  return (
    <div className="orders">
      <div className="head-row">
        <h1>Feedback &amp; Concerns</h1>
        {!writing && <button className="btn" onClick={() => setWriting(true)}>Send a message</button>}
      </div>
      {writing && <NewConcern presetOrder={params.get("order") ?? ""} onCancel={() => setWriting(false)} />}
      {q.isPending && <p role="status">Loading your messages…</p>}
      {q.isError && <div role="alert" className="notice danger"><p>{q.error.message}</p><button className="btn ghost" onClick={() => q.refetch()}>Try again</button></div>}
      {q.data && q.data.length === 0 && !writing && <p className="quiet">You have not sent any feedback or concerns yet. Tell us how we are doing, or report a problem with an order.</p>}
      {q.data && q.data.length > 0 && (
        <ul className="olist">
          {q.data.map((c) => (
            <li key={c.id} className="orow">
              <Link to={`/concerns/${c.id}`} className="orow-link">
                <span className="orow-no mono">{c.ref}</span>
                <span className="orow-items">{c.subject}</span>
                <span className="orow-meta">{c.kindLabel}{c.orderNo && <> · order <span className="mono">{c.orderNo}</span></>} · <time dateTime={c.createdAt}>{formatDateTime(c.createdAt)}</time>{c.replies > 0 && ` · ${c.replies} ${c.replies === 1 ? "reply" : "replies"} from BFDC`}</span>
                <span className="orow-status"><StatusMark status={c.status} /></span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function NewConcern({ presetOrder, onCancel }: { presetOrder: string; onCancel: () => void }) {
  const qc = useQueryClient();
  const nav = useNavigate();
  const orders = useMyOrders();
  // One key per form: a double click or a retry after a lost answer returns the same message, never a second one.
  const [operationKey] = useState(() => crypto.randomUUID());
  const [fields, setFields] = useState<Fields>({});
  const [err, setErr] = useState("");
  const m = useMutation({
    mutationFn: (b: Record<string, unknown>) => post<ConcernFull>("/concerns", b),
    onSuccess: (c) => { void qc.invalidateQueries({ queryKey: ["concerns"] }); nav(`/concerns/${c.id}`, { state: { sent: true } }); },
    onError: (e) => { if (e instanceof ApiError && e.fields) setFields(e.fields); setErr(e instanceof ApiError && e.code === "validation" ? "" : e.message); },
  });
  return (
    <form className="ruled-section concern-form" noValidate aria-labelledby="new-h" aria-busy={m.isPending}
      onSubmit={(e) => {
        e.preventDefault();
        const d = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
        const fe: Fields = {};
        if (!d.kind) fe.kind = ["Choose Feedback or Concern"];
        if ((d.subject ?? "").trim().length < 3) fe.subject = ["Enter a short subject"];
        if ((d.message ?? "").trim().length < 5) fe.message = ["Write at least a few words"];
        setFields(fe); setErr("");
        if (!Object.keys(fe).length && !m.isPending) m.mutate({ operationKey, kind: d.kind, subject: d.subject, message: d.message, orderNo: d.orderNo || undefined });
      }}>
      <h2 id="new-h" className="section-title">New message</h2>
      {err && <p className="notice danger" role="alert">{err}</p>}
      <fieldset className="field">
        <legend>Type</legend>
        <div className="choice-row">
          <label className="choice"><input type="radio" name="kind" value="CONCERN" defaultChecked={!!presetOrder} /> Concern <span className="quiet">(a problem you want BFDC to fix)</span></label>
          <label className="choice"><input type="radio" name="kind" value="FEEDBACK" /> Feedback <span className="quiet">(praise or a suggestion)</span></label>
        </div>
        {fields.kind && <span className="err">{fields.kind[0]}</span>}
      </fieldset>
      <div className="field">
        <label htmlFor="c-order">Related order (optional)</label>
        <select id="c-order" name="orderNo" defaultValue={presetOrder} aria-invalid={fields.orderNo ? true : undefined}>
          <option value="">No specific order</option>
          {(orders.data ?? []).map((o) => <option key={o.orderNo} value={o.orderNo}>{o.orderNo} · {formatDateTime(o.createdAt)}</option>)}
        </select>
        {fields.orderNo && <span className="err">{fields.orderNo[0]}</span>}
      </div>
      <Field label="Subject" name="subject" maxLength={120} required error={fields.subject} data-autofocus />
      <TextArea label="Message" name="message" maxLength={2000} rows={5} error={fields.message} />
      <div className="row-actions">
        <button className="btn" disabled={m.isPending} aria-busy={m.isPending || undefined}>{m.isPending ? "Sending…" : "Send message"}</button>
        <button type="button" className="btn ghost" onClick={onCancel} disabled={m.isPending}>Cancel</button>
      </div>
    </form>
  );
}

/** One concern: the original message, BFDC's replies, and a reply box while it is not resolved. */
export function ConcernDetail() {
  const { id } = useParams();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["concern", id], queryFn: () => api<ConcernFull>(`/concerns/${id}`) });
  const [key, setKey] = useState(() => crypto.randomUUID());
  const [text, setText] = useState("");
  const [fieldErr, setFieldErr] = useState<string[] | undefined>();
  const [msg, setMsg] = useState<{ tone: "ok" | "attention"; text: string } | null>(null);
  const reply = useMutation({
    mutationFn: (message: string) => post<ConcernFull>(`/concerns/${id}/reply`, { operationKey: key, message }),
    onSuccess: (c) => { qc.setQueryData(["concern", id], c); void qc.invalidateQueries({ queryKey: ["concerns"] }); setText(""); setKey(crypto.randomUUID()); setMsg({ tone: "ok", text: "Reply sent." }); },
    onError: (e) => { if (e instanceof ApiError && e.fields?.message) { setFieldErr(e.fields.message); return; } setMsg({ tone: "attention", text: e.message }); void q.refetch(); },
  });

  if (q.isPending) return <p role="status">Loading…</p>;
  if (q.isError) {
    const nf = q.error instanceof ApiError && q.error.status === 404;
    return (
      <section className="empty" role="alert">
        <h1>{nf ? "We could not find that message" : "Something went wrong"}</h1>
        <p>{nf ? "It may belong to another account, or the link is wrong." : q.error.message}</p>
        <p className="row-actions">{!nf && <button className="btn ghost" onClick={() => q.refetch()}>Try again</button>}<Link className="btn ghost" to="/concerns">Back to Feedback &amp; Concerns</Link></p>
      </section>
    );
  }
  const c = q.data;
  return (
    <div className="track concern">
      <p className="crumb"><Link to="/concerns">Feedback &amp; Concerns</Link> <span aria-hidden="true">/</span> <span className="mono">{c.ref}</span></p>
      <header className="track-head">
        <div>
          <h1>{c.subject}</h1>
          <p className="quiet">{c.kindLabel} · <span className="mono">{c.ref}</span> · sent <time dateTime={c.createdAt}>{formatDateTime(c.createdAt)}</time>{c.orderNo && <> · order <Link className="mono" to={`/orders/${c.orderNo}`}>{c.orderNo}</Link></>}</p>
        </div>
        <StatusMark status={c.status} />
      </header>
      <p className={`notice${c.status === "RESOLVED" ? " ok" : ""}`}>{STATUS_HELP[c.status]} <span className="sr-only">Status: {CONCERN_STATUS_LABELS[c.status]}.</span></p>
      {msg && <p className={`notice ${msg.tone}`} role={msg.tone === "ok" ? "status" : "alert"}>{msg.text}</p>}
      <ol className="thread" aria-label="Messages">
        <li className="thread-msg mine"><p className="thread-meta"><strong>You</strong> · <time dateTime={c.createdAt}>{formatDateTime(c.createdAt)}</time></p><p className="thread-body">{c.message}</p></li>
        {c.thread.map((t) => (
          <li key={t.id} className={`thread-msg${t.fromCustomer ? " mine" : " theirs"}`}>
            <p className="thread-meta"><strong>{t.author}</strong> · <time dateTime={t.at}>{formatDateTime(t.at)}</time></p>
            <p className="thread-body">{t.message}</p>
          </li>
        ))}
      </ol>
      {c.canReply && (
        <form className="reply-box" noValidate onSubmit={(e) => {
          e.preventDefault(); setMsg(null);
          if (text.trim().length < 5) { setFieldErr(["Write at least a few words"]); return; }
          setFieldErr(undefined); reply.mutate(text);
        }}>
          <TextArea label="Add a reply" name="message" maxLength={2000} value={text} onChange={(e) => setText(e.target.value)} error={fieldErr} hint="BFDC sees your reply with the rest of this conversation." />
          <button className="btn" disabled={reply.isPending} aria-busy={reply.isPending || undefined}>{reply.isPending ? "Sending…" : "Send reply"}</button>
        </form>
      )}
    </div>
  );
}
