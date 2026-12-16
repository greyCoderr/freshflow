import { useRef, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { MEMBER_STATUS_LABELS, MEMBERSHIP_TYPES, type MemberStatus } from "@freshflow/shared";
import { api, ApiError, post } from "../lib/api";
import { useSession } from "../lib/session";
import { Field } from "./Field";
import { SelectField } from "./SelectField";

interface Application { memberNo: string; fullName: string; membershipType: string; membershipDate: string; status: MemberStatus; statusReason: string | null }

/** Customer side of membership: see your application or apply (re-apply after deactivation). */
export function MembershipSection() {
  const s = useSession();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["my-membership"], queryFn: () => api<{ application: Application | null }>("/membership") });
  const key = useRef(crypto.randomUUID());
  const [fields, setFields] = useState<Record<string, string[] | undefined>>({});
  const [err, setErr] = useState("");
  const apply = useMutation({
    mutationFn: (body: Record<string, string>) => post<{ application: Application }>("/membership", { ...body, operationKey: key.current }),
    onSuccess: (d) => { qc.setQueryData(["my-membership"], { application: d.application }); key.current = crypto.randomUUID(); setFields({}); setErr(""); },
    onError: (e) => {
      if (e instanceof ApiError) { setFields(e.fields ?? {}); setErr(e.fields ? "" : e.message); if (e.code === "already_applied") qc.invalidateQueries({ queryKey: ["my-membership"] }); }
      else setErr("Could not send. Check your connection and try again.");
    },
  });
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    apply.mutate(Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>);
  };
  const a = q.data?.application;
  const canApply = !a || a.status === "INACTIVE";

  return (
    <section aria-labelledby="mem-h" className="ruled-section">
      <h2 id="mem-h">BFDC membership</h2>
      {q.isPending && <p className="muted">Loading…</p>}
      {q.isError && <p className="notice danger" role="alert">Could not load your membership.</p>}
      {a && (
        <dl className="facts">
          <div><dt>Member no.</dt><dd className="mono">{a.memberNo}</dd></div>
          <div><dt>Type</dt><dd>{a.membershipType}</dd></div>
          <div><dt>Status</dt><dd>{MEMBER_STATUS_LABELS[a.status]}{a.status === "PENDING" && " (waiting for BFDC to review)"}</dd></div>
          {a.statusReason && <div><dt>Note from BFDC</dt><dd>{a.statusReason}</dd></div>}
        </dl>
      )}
      {q.isSuccess && canApply && (
        <form onSubmit={submit} noValidate className="mem-form">
          <p className="muted">{a ? "Your membership is inactive. You can apply again." : "Farmers and cooperatives can apply to become BFDC members. The office reviews each application."}</p>
          {err && <p className="notice danger" role="alert">{err}</p>}
          <Field label="Full name" name="fullName" defaultValue={a?.fullName ?? s.user?.fullName} error={fields.fullName} required autoComplete="name" />
          <Field label="Address" name="address" error={fields.address} required autoComplete="street-address" />
          <Field label="Mobile number" name="contactNumber" error={fields.contactNumber} required inputMode="tel" autoComplete="tel" placeholder="09171234567" />
          <SelectField label="Membership type" name="membershipType" options={MEMBERSHIP_TYPES} defaultValue={a?.membershipType ?? MEMBERSHIP_TYPES[0]} error={fields.membershipType} />
          <div><button className="btn" disabled={apply.isPending}>{apply.isPending ? "Sending…" : "Apply for membership"}</button></div>
        </form>
      )}
    </section>
  );
}
