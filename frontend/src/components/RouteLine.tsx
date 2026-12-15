import { ORDER_STATUS_LABELS, orderRoute, type OrderStatus } from "@freshflow/shared";
import { formatDateTime } from "../lib/format";

export interface RouteStep { fromStatus: string | null; toStatus: string; at: string; actorRole: string | null; reason: string | null }
const ROLE_WORD: Record<string, string> = { CUSTOMER: "You", SALES: "BFDC sales", PLANT_STAFF: "BFDC plant", ADMIN: "BFDC office", MEMBERSHIP_HR: "BFDC office" };

/**
 * 07 §5.5 route-line timeline. Filled dot = done, ring = current, hollow = future, cross = ended.
 * Each step has a text label, time and who moved it (role only, never a staff name). State is in the text too.
 */
export function RouteLine({ status, fulfillment, history }: { status: OrderStatus; fulfillment: "PICKUP" | "DELIVERY"; history: RouteStep[] }) {
  const reached = new Map(history.map((h) => [h.toStatus, h]));
  const ended = status === "REJECTED" || status === "CANCELLED";
  const route = orderRoute(fulfillment);
  // An ended order shows the steps it actually passed, then the end.
  const steps: OrderStatus[] = ended ? [...route.filter((s) => reached.has(s)), status] : route;
  const currentIdx = steps.indexOf(status);

  return (
    <ol className="route" aria-label="Order progress">
      {steps.map((s, i) => {
        const h = reached.get(s);
        const state = ended && s === status ? "ended" : i < currentIdx ? "done" : i === currentIdx ? (s === "COMPLETED" ? "done" : "current") : "future";
        const word = { done: "Done", current: "Current step", future: "Not yet", ended: "Ended" }[state];
        return (
          <li key={s} className={`route-step ${state}`} aria-current={state === "current" ? "step" : undefined}>
            <span className="route-dot" aria-hidden="true">{state === "ended" ? "✕" : ""}</span>
            <div className="route-text">
              <p className="route-label">{ORDER_STATUS_LABELS[s]} <span className="sr-only">({word})</span></p>
              {h && <p className="route-meta"><time dateTime={h.at}>{formatDateTime(h.at)}</time>{h.actorRole && <> · {ROLE_WORD[h.actorRole] ?? "BFDC"}</>}</p>}
              {h?.reason && <p className="route-reason">Reason: {h.reason}</p>}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
