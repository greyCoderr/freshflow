# FreshFlow (BFDC)

Web-based management system for the Bicol Federation of Dairy Cooperative: online ordering, inventory and point of sale,
feedback and concerns, membership profiling, human resources, reports, and role-based administration.
Stack: React + Vite, Node + Express, MySQL (Prisma), TypeScript. Progress and test results: `docs/STATUS.md`.

---

## 1. Run it on your laptop (Windows, XAMPP)

Needs Node 22 or newer and XAMPP with MySQL running. In phpMyAdmin create an empty database `freshflow`.

```
copy .env.example .env
npm install
npm run db:deploy      # creates/updates the tables (safe to run again)
npm run db:seed        # roles, first admin, sample products (safe to run again)
npm run dev            # opens the web app on http://localhost:5173
```

First sign-in: username `admin`, password = `ADMIN_PASSWORD` in your `.env`.

Tests (MySQL must be running; the DB tests use their own database `freshflow_test`, created and wiped automatically):

```
npm run typecheck
npm test               # all tests
npm run test:unit      # tests that need no database
```

If your MySQL root user has a password, set `TEST_DATABASE_URL` in `.env` (the database name must end in `_test`).

---

## 2. Production (Hostinger) — do these in order

FreshFlow is one Node app: the Express server answers `/api/...` and also serves the built web pages, so you deploy one app and one database.

1. **Database.** In hPanel > Databases > MySQL, create a database and a user. Write down host, port, name, user and password.
2. **Node.js app.** In hPanel > Websites > Add website > Node.js web app (Business or Cloud plans), import the project from GitHub or upload a ZIP of the project **without** `node_modules`, `.env` and `frontend/dist`.
   - Node version: 22 or newer.
   - Build command: `npm install && npm run build`
   - Start command: `npm start` (entry file `backend/dist/server.js`).
3. **Environment variables** (hPanel deployment settings, never committed to Git):

   | Name | Value |
   |---|---|
   | `NODE_ENV` | `production` |
   | `DATABASE_URL` | `mysql://USER:PASSWORD@HOST:PORT/DBNAME` (URL-encode special characters in the password) |
   | `JWT_SECRET` | a long random value, 32+ characters. Make one with `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` |
   | `COOKIE_SECURE` | `true` (the site must be on HTTPS) |
   | `DEFAULT_PASSWORD` | your own temporary password for new staff accounts, 10+ characters |
   | `ADMIN_USERNAME` / `ADMIN_PASSWORD` | the first administrator (used once by `db:seed`); 10+ characters, not the sample |
   | `SESSION_HOURS` | `12` (optional) |
   | `AUTH_RATE_LIMIT` | `30` (optional; sign-in attempts per IP per 15 minutes) |
   | `CHECKOUT_RATE_LIMIT` | `10` (optional; checkouts per customer per 15 minutes) |

   The server **refuses to start** in production if `COOKIE_SECURE` is not `true`, or `JWT_SECRET` / `DEFAULT_PASSWORD` are missing, too weak, or the sample values from `.env.example`. The error says which name is wrong and never prints the value.
4. **Tables and first admin.** In the app's terminal (or SSH): `npm run db:deploy` then `npm run db:seed`. The seed refuses to create the admin with a sample password. In production the first admin **must change the password at first sign-in**.
5. **Check it.** Open `https://YOUR-SITE/api/health` → `{"ok":true,"db":"up"}`. Then run the smoke test from your laptop (section 5).
6. **Before the real launch** replace the sample products (Admin > Products) and set real stock (Inventory > Stock In).

**Updating later:** deploy the new code, then `npm run db:deploy` (applies only new migrations; never edit an applied migration), then restart the app.

**File uploads:** FreshFlow stores no uploaded files. Product photos are links (`https://…`). If uploads are added later, keep the folder **outside** the deployed project folder so a redeploy cannot delete it.

### Backups

- Daily: hPanel > Files > Backups (or Databases > phpMyAdmin > Export, SQL format). Keep at least 7 days and one copy off the server (for example the BFDC office PC).
- Before every update: export the database first.
- From a terminal: `mysqldump --single-transaction --routines -h HOST -u USER -p DBNAME > freshflow-YYYY-MM-DD.sql`
- Restore test: once a month import a backup into a spare database and open it with `DATABASE_URL` pointing there.
- Backups contain personal data (members, employees, customers): store them as carefully as the live database (RA 10173).

### Security settings already in place

- Passwords: bcrypt hashes only. Nobody, including admins, can see or recover a password. An admin can only reset to the temporary password, which ends all of that user's sessions and forces a change.
- Sessions: httpOnly cookie, `Secure` in production, server-checked on every request. Deactivation, role change and password change end sessions immediately.
- Every API area is behind a permission check (`shared/src/access.ts`); members, employees and HR records need their own permissions.
- Security headers through helmet (CSP, HSTS, frame, referrer, nosniff). Request body limit 100 KB.
- Rate limits: 600 API requests per IP per 15 minutes, sign-in/register `AUTH_RATE_LIMIT`, checkout `CHECKOUT_RATE_LIMIT` per user.
- Money is stored in integer centavos. Stock changes only through stock movement rows, with row locks against two people buying the last item at once.
- Every change by staff is written to the audit log (Admin > Audit Log). Completed records are never deleted.
- CSV exports neutralise cells that look like spreadsheet formulas.

### `npm audit` review (Dec 16, 2026; `npm audit fix --force` deliberately not run)

| Package | Severity | Where it runs | Decision |
|---|---|---|---|
| vitest, @vitest/mocker, tinypool | critical/moderate | tests only, never deployed | Keep. Fix needs vitest 5 (major). Do not run the test runner's browser/UI server on a shared network |
| prisma → @prisma/config → effect, deepmerge-ts | high | Prisma command line (migrate, generate) reading our own config | Keep Prisma 6.19.x as agreed. No user input reaches it |
| react-router / react-router-dom 6 | high | browser | Open-redirect issue mitigated: post-login `next` paths with backslashes or control characters are refused (`safeNextPath`, unit-tested). SSR issue does not apply (no SSR). ReDoS only affects the user's own tab. Upgrade to v7 is a major change for later |
| zod 3 | high | server validation | Mitigated: request bodies are capped at 100 KB and every array in our schemas has a `.max()`. Upgrade to zod 4 is a major change for later |

---

## 3. User manual (customers)

1. **Create an account:** Sign in page > Create an account (name, email, PH mobile number, password).
2. **Order:** Products > add to cart > Cart > Checkout. Choose Pickup, check your name and number, place the order. You get an order number such as `FF-261216-AB12C`.
3. **Follow your order:** My Orders shows the status: New → Confirmed → Preparing → Ready for Pickup → Completed. You can cancel while it is still New.
4. **Pay at pickup:** bring the order number. Online payment is not part of FreshFlow.
5. **Report a problem or send feedback:** Feedback & Concerns, or "Report a problem…" on an order. You see BFDC's reply in the same thread and can answer until it is Resolved.
6. **Become a member:** Account > BFDC membership > Apply. The office reviews it; you see Pending, then Active (or a reason if declined).
7. **Forgot your password:** ask the BFDC office to reset it. You then sign in with the temporary password they give you and choose a new one.

## 4. Staff and admin manual

Everyone signs in on the same page. What you see depends on your role (Admin > Roles & Permissions).

| Role | Main screens |
|---|---|
| Sales | Point of Sale, Orders, Concerns, Inventory (view), Members (view), Reports |
| Plant Staff | Inventory (stock in, adjust), Stock Movements, Raw Materials, Orders, Reports |
| Membership & HR | Members, Employees, Reports (no stock report) |
| Administrator | everything, plus Users, Roles & Permissions, Audit Log, Products |

- **Orders:** open a New order > Confirm or Reject (reason required). Move it along: Preparing > Ready for Pickup > Completed. New orders with no answer are rejected automatically after `new_order_expiry_hours` (default 24) and their stock is released.
- **Point of Sale:** tap products, enter the cash received, Complete sale, print the receipt. If someone online bought the last one first, FreshFlow tells you which item to remove.
- **Inventory:** Stock In for deliveries from the plant; Adjust for spoilage or count corrections (reason required). Low and Out marks follow each product's reorder level. Every change is a stock movement row.
- **Concerns:** Open ones are listed first. Reply, then mark Resolved.
- **Members:** Register a walk-in member (Active at once), or approve online applications (Pending). Possible duplicates (same name and number) need a confirmation. Deactivate with a reason; records are never deleted. Print the list or a profile.
- **Employees:** add an employee, change status (leave, resignation and termination need a reason), add HR records (Memo, Leave, Training, Evaluation, Other). Records cannot be edited or deleted; add a new record to correct one. Optionally link the employee to their staff login.
- **Reports:** choose Sales, Orders, Stock, Members or Employees and a date range, then Print or Download CSV (orders and sales). Sales count POS sales when paid and online orders when completed.
- **Dashboard:** today's counter and online sales, orders waiting, low stock, open concerns, recent orders.
- **Admin > Users:** add staff accounts (they get the temporary password and must change it), change a staff role (they are signed out), reset a password, deactivate or activate. The last active administrator cannot be demoted or deactivated.
- **Admin > Roles & Permissions:** tick what each role may do. Administrator always has everything. Changes apply on each user's next click.
- **Admin > Audit Log:** who did what and when; filter by person, action, record and date.
- **Stock check:** `npm run inventory:reconcile` compares every balance with its movement rows and lists any difference.

## 5. Smoke test (after every deployment)

Creates one test customer, one order (confirmed) and one POS sale of one item, then checks the reports. Run it from your laptop against the site:

```
set SMOKE_BASE_URL=https://YOUR-SITE
set SMOKE_STAFF_LOGIN=admin
set SMOKE_STAFF_PASSWORD=the-admin-password
npm run smoke
```

(In Git Bash: `SMOKE_BASE_URL=https://YOUR-SITE SMOKE_STAFF_LOGIN=admin SMOKE_STAFF_PASSWORD=... npm run smoke`.)
It prints each step and `SMOKE TEST PASSED`, or the first step that failed. Afterwards an administrator may cancel the test order in Staff > Orders (confirmed orders need the "Cancel confirmed orders" permission).

---

Docs for the team and for Claude: `docs/` (start with `00-MASTER-PROMPT.md`). Accessibility check: `docs/ACCESSIBILITY-CHECKLIST.md`.
