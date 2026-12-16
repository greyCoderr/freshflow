import { useId, type SelectHTMLAttributes } from "react";

/** A labelled select with error text wired for screen readers (same pattern as Field). */
export function SelectField({ label, name, error, options, placeholder, ...rest }: {
  label: string; name: string; error?: string[] | string; options: readonly (string | { value: string; label: string })[]; placeholder?: string;
} & SelectHTMLAttributes<HTMLSelectElement>) {
  const id = useId();
  const msg = Array.isArray(error) ? error[0] : error;
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <select id={id} name={name} aria-invalid={msg ? true : undefined} aria-describedby={msg ? `${id}-err` : undefined} {...rest}>
        {placeholder !== undefined && <option value="">{placeholder}</option>}
        {options.map((o) => typeof o === "string" ? <option key={o} value={o}>{o}</option> : <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
      {msg && <span id={`${id}-err`} className="err">{msg}</span>}
    </div>
  );
}
