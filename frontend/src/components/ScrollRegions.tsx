import { useEffect } from "react";

/**
 * Wide tables sit in .table-scroll boxes. When a box really scrolls sideways it becomes a labelled, focusable region,
 * so keyboard users can scroll it with the arrow keys (WCAG 2.1.1). Boxes that fit get no extra tab stop.
 */
export function ScrollRegions() {
  useEffect(() => {
    const update = () => {
      for (const el of document.querySelectorAll<HTMLElement>(".table-scroll")) {
        const scrolls = el.scrollWidth > el.clientWidth + 1;
        if (scrolls && el.tabIndex !== 0) {
          el.tabIndex = 0; el.setAttribute("role", "region");
          const cap = el.querySelector("caption")?.textContent?.trim();
          el.setAttribute("aria-label", `${cap || "Table"} (scrolls sideways)`);
        } else if (!scrolls && el.hasAttribute("tabindex")) {
          el.removeAttribute("tabindex"); el.removeAttribute("role"); el.removeAttribute("aria-label");
        }
      }
    };
    let frame = 0;
    const schedule = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(update); };
    const mo = new MutationObserver(schedule);
    mo.observe(document.body, { childList: true, subtree: true });
    window.addEventListener("resize", schedule);
    schedule();
    return () => { mo.disconnect(); window.removeEventListener("resize", schedule); cancelAnimationFrame(frame); };
  }, []);
  return null;
}
