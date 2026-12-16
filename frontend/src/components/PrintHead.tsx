import { formatDateTime } from "../lib/format";

/** Shown only on paper: who printed what, when. Screens never see it. */
export function PrintHead({ title, sub }: { title: string; sub?: string }) {
  return (
    <div className="print-head" aria-hidden="true">
      <p className="ph-org">Bicol Federation of Dairy Cooperative · FreshFlow</p>
      <p className="ph-title">{title}</p>
      <p className="ph-sub">{sub ? `${sub} · ` : ""}Printed {formatDateTime(new Date().toISOString())}</p>
    </div>
  );
}
