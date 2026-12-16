# 0013 polish and accessibility checklist

Checked on Dec 16, 2026 against the production build (`npm run build && npm start`) in headless Google Chrome (Playwright).
"Checked" means a script or a person actually ran it, and the result is written next to it.

## Checked

| Area | How | Result |
|---|---|---|
| WCAG 2.1 A/AA automated rules | axe-core 4 on 29 screens (guest 4, customer 6, admin 17, plant staff 2) at 360 px and 1440 px | 0 violations after fixes (before: `definition-list` on dashboard/report tiles, `scrollable-region-focusable` on wide tables) |
| Colour contrast (AA) | part of the axe run above (`color-contrast`) | 0 violations |
| Sideways scrolling | every screen above at 360, 768, 1024, 1440 px | none (fixed: Users search button, Audit date inputs, Dashboard recent-orders table) |
| Touch targets | every visible button, link, input and select measured at 360 and 1440 px: flagged if under 44 px in both directions or under 24 px in either | 0 flagged. Inline text links and links in table cells use the WCAG 2.5.8 spacing exception. On touch screens (`pointer: coarse`) compact buttons, segment buttons, small selects, icon buttons and link buttons grow to 44 px |
| Keyboard: dialogs | Employees > Add employee opened with Enter, 15 x Tab stays inside the dialog, Escape closes, focus returns to the opener | pass |
| Keyboard: skip link | first Tab on a staff page lands on "Skip to content" | pass |
| Keyboard: wide tables | a table box that scrolls sideways becomes a focusable, labelled region (arrow keys scroll it); boxes that fit add no tab stop | pass (axe) |
| Staff rail under 1024 px | "Menu" button opens the labelled navigation drawer; Escape closes it | pass |
| Reduced motion | `prefers-reduced-motion: reduce` turns off transitions and animations | pass (computed transition 0s) |
| Loading state | every list and report shows a "Loading…" status line | checked by reading every page; seen in screenshots |
| Empty and no-result states | lists show "No … yet" or "No … match these filters" with Clear filters | seen in Members, Employees, Users, Audit, Reports |
| Network error + retry | `/api/members` aborted: "Cannot reach FreshFlow. Check your connection, then try again." with Try again; Try again recovers | pass |
| Server error + retry | `/api/employees` answered 500: alert with the message and Try again | pass |
| Session expired | cookies cleared, then a click: sent to Sign in with "Your session ended. Sign in again to continue." | pass |
| 403 | Plant Staff opens /staff/employees by URL: "No access to this page", no employee data in the page | pass |
| Validation errors | field errors under each field, wired with `aria-describedby`, first error announced (`role="alert"`) | checked in the 0008 to 0012 browser runs (concern form, member/employee forms, HR record, role dialog, report date range) |
| In-progress submit | submit buttons are disabled and say "Saving…/Sending…/Creating…" while busy; dialogs ignore Escape while busy | seen in code and runs |
| Success messages | `role="status"` notices after each change (registered, saved, approved, record added, role changed, password reset) | checked in the browser runs |
| Print | member/employee list and profile, sales report: header with BFDC name, title, period and print time; navigation, buttons and notices hidden | checked with print emulation |
| Console errors | no console errors or page errors on any screen above (except the ones the network tests cause on purpose) | pass |

## Not checked (do these by hand before the defence)

- A real screen reader (NVDA on Windows or TalkBack on Android). Only the semantics were checked (labels, roles, live regions).
- Real phones and tablets. Widths were emulated in desktop Chrome; touch behaviour and the on-screen keyboard were not tried.
- Firefox and Safari.
- 200% browser zoom and Windows high-contrast mode.
- A full keyboard-only walk through the POS checkout and the customer checkout (only dialogs, skip link and drawer were driven by keyboard here).
- Copy review by BFDC staff (wording is plain English; Filipino or Bikol versions are not planned).
- Printing on a real printer (only print preview in Chrome).
