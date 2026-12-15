import { useEffect, useRef, type FormEvent, type ReactNode } from "react";

const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

/**
 * Modal form dialog on the native <dialog>: the page behind is inert, Escape closes (unless busy), Tab and
 * Shift+Tab stay inside (focus trap), the first field gets focus, and focus returns to the opener on close.
 * Used for cancel/reject reasons, Stock In and Adjust, and the POS confirmation step.
 */
export function Dialog({ open, title, children, submitLabel, danger, busy, onSubmit, onClose, wide, labelId = "dlg-form-title" }: {
  open: boolean; title: string; children: ReactNode; submitLabel: string; danger?: boolean; busy?: boolean;
  onSubmit: (form: HTMLFormElement) => void; onClose: () => void; wide?: boolean; labelId?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const opener = useRef<Element | null>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      opener.current = document.activeElement;
      d.showModal();
      d.querySelector<HTMLElement>("[data-autofocus]")?.focus() ?? d.querySelector<HTMLElement>(FOCUSABLE)?.focus();
    }
    if (!open && d.open) { d.close(); (opener.current as HTMLElement | null)?.focus?.(); }
  }, [open]);

  function trap(e: React.KeyboardEvent<HTMLDialogElement>) {
    if (e.key !== "Tab") return;
    const els = [...(ref.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])];
    if (els.length === 0) return;
    const first = els[0]!, last = els[els.length - 1]!;
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  }
  function submit(e: FormEvent<HTMLFormElement>) { e.preventDefault(); if (!busy) onSubmit(e.currentTarget); }

  return (
    <dialog ref={ref} className={`dialog${wide ? " wide" : ""}`} aria-labelledby={labelId} onKeyDown={trap}
      onCancel={(e) => { e.preventDefault(); if (!busy) onClose(); }}>
      {open && (
        <form onSubmit={submit} noValidate>
          <h2 id={labelId}>{title}</h2>
          <div className="dialog-body">{children}</div>
          <div className="dialog-actions">
            <button type="button" className="btn ghost" onClick={onClose} disabled={busy}>Go back</button>
            <button type="submit" className={`btn${danger ? " danger" : ""}`} disabled={busy} aria-busy={busy || undefined}>{busy ? "Working…" : submitLabel}</button>
          </div>
        </form>
      )}
    </dialog>
  );
}

/** Textarea field with label, hint and error wired for screen readers. */
export function TextArea({ label, name, error, hint, ...rest }: { label: string; name: string; error?: string[] | string; hint?: ReactNode } & React.TextareaHTMLAttributes<HTMLTextAreaElement>) {
  const msg = Array.isArray(error) ? error[0] : error;
  const id = `ta-${name}`;
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <textarea id={id} name={name} rows={3} aria-invalid={msg ? true : undefined}
        aria-describedby={[hint ? `${id}-hint` : "", msg ? `${id}-err` : ""].filter(Boolean).join(" ") || undefined} {...rest} />
      {hint && <span id={`${id}-hint`} className="hint">{hint}</span>}
      {msg && <span id={`${id}-err`} className="err">{msg}</span>}
    </div>
  );
}
