// FreshFlow smoke test: register -> order -> confirm -> POS sale -> report, against a running server.
// It CREATES real records (a customer, an order, a POS sale). Run it on your laptop or a staging copy,
// or on the live site only right after deployment, then reject/cancel the test order if you want it gone.
//
//   SMOKE_BASE_URL=http://localhost:3000 SMOKE_STAFF_LOGIN=admin SMOKE_STAFF_PASSWORD=... npm run smoke
//
// The staff account needs order.manage, pos.sell and report.view (an Administrator has them all).
// No dependencies: plain Node 22 fetch. Passwords are never printed.
import { randomUUID } from "node:crypto";

const BASE = (process.env.SMOKE_BASE_URL || "http://localhost:3000").replace(/\/$/, "");
const STAFF = process.env.SMOKE_STAFF_LOGIN, STAFF_PW = process.env.SMOKE_STAFF_PASSWORD;
if (!STAFF || !STAFF_PW) { console.error("Set SMOKE_STAFF_LOGIN and SMOKE_STAFF_PASSWORD (an Administrator account)."); process.exit(2); }

let step = 0;
const ok = (msg) => console.log(`  ✓ ${++step}. ${msg}`);
const fail = (msg, extra) => { console.error(`  ✗ ${++step}. ${msg}${extra ? `\n      ${extra}` : ""}`); process.exit(1); };

/** A tiny cookie-keeping client for one person. */
function client() {
  let cookie = "";
  return async (method, path, body) => {
    const res = await fetch(BASE + path, { method, headers: { "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}) }, body: body ? JSON.stringify(body) : undefined, redirect: "manual" });
    const set = res.headers.getSetCookie?.() ?? [];
    if (set.length) cookie = set.map((c) => c.split(";")[0]).join("; ");
    const text = await res.text();
    let json; try { json = JSON.parse(text); } catch { json = text; }
    return { status: res.status, body: json, headers: res.headers };
  };
}
const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila" }).format(new Date());
const peso = (c) => `₱${(c / 100).toFixed(2)}`;

console.log(`FreshFlow smoke test against ${BASE}`);
const health = await fetch(`${BASE}/api/health`).then((r) => r.json()).catch((e) => ({ error: String(e) }));
if (!health.ok) fail("health check", JSON.stringify(health)); else ok("health: API up, database up");

const cust = client();
const tag = Date.now().toString(36);
const email = `smoke-${tag}@example.com`;
const custPw = `Smoke-${randomUUID().slice(0, 12)}`;
let r = await cust("POST", "/api/auth/register", { fullName: "Smoke Test Customer", email, contactNumber: "09171234567", password: custPw });
if (r.status !== 201) fail("register a customer", `${r.status} ${JSON.stringify(r.body)}`); else ok(`registered customer ${email}`);
r = await cust("POST", "/api/auth/login", { identifier: email, password: custPw });
if (r.status !== 200) fail("customer sign-in", `${r.status}`); else ok("customer signed in");

r = await cust("GET", "/api/products");
const product = Array.isArray(r.body) ? r.body.find((p) => p.available >= 2) : null;
if (!product) fail("find a product with at least 2 in stock", "Add stock in Inventory first."); else ok(`product: ${product.name} (${peso(product.priceCentavos)}, ${product.available} available)`);

r = await cust("POST", "/api/cart/items", { productId: product.id, quantity: 1 });
if (r.status !== 200) fail("add to cart", `${r.status} ${JSON.stringify(r.body)}`);
r = await cust("GET", "/api/cart");
const total = r.body.totalCentavos;
r = await cust("POST", "/api/orders", { operationKey: randomUUID(), contactName: "Smoke Test Customer", contactNumber: "09171234567", fulfillment: "PICKUP", note: "Smoke test order: safe to reject", expectedTotalCentavos: total });
if (r.status !== 201) fail("place an order", `${r.status} ${JSON.stringify(r.body)}`);
const orderNo = r.body.orderNo; ok(`order placed: ${orderNo} (${peso(total)})`);

const staff = client();
r = await staff("POST", "/api/auth/login", { identifier: STAFF, password: STAFF_PW });
if (r.status !== 200) fail("staff sign-in", `${r.status} (check SMOKE_STAFF_LOGIN / SMOKE_STAFF_PASSWORD)`);
if (r.body?.mustChangePassword) fail("staff sign-in", "This account must change its temporary password first. Sign in on the website once, then run again.");
ok("staff signed in");

r = await staff("GET", `/api/staff/orders?view=all&q=${encodeURIComponent(orderNo)}`);
const staffOrder = r.body?.orders?.find((o) => o.orderNo === orderNo);
if (!staffOrder) fail("find the order in Staff > Orders", `${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
r = await staff("POST", `/api/staff/orders/${staffOrder.id}/status`, { operationKey: randomUUID(), to: "CONFIRMED" });
if (r.status !== 200) fail("confirm the order", `${r.status} ${JSON.stringify(r.body)}`); else ok(`order ${orderNo} confirmed (stock deducted or reserved per the deduct_at setting)`);

r = await staff("POST", "/api/pos/sales", { operationKey: randomUUID(), items: [{ productId: product.id, quantity: 1 }], amountPaidCentavos: product.priceCentavos });
if (r.status !== 201) fail("POS sale", `${r.status} ${JSON.stringify(r.body)}`); else ok(`POS sale ${r.body.sale?.reference ?? ""} recorded (${peso(product.priceCentavos)}, exact cash)`);

r = await staff("GET", `/api/reports/sales?from=${today}&to=${today}`);
if (r.status !== 200 || !(r.body.totals?.posCount >= 1)) fail("sales report shows today's POS sale", `${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
ok(`sales report for ${today}: ${r.body.totals.posCount} POS sale(s), ${peso(r.body.totals.allCentavos)} in total`);
r = await staff("GET", `/api/reports/orders.csv?from=${today}&to=${today}`);
if (r.status !== 200 || !String(r.body).includes(orderNo)) fail("orders CSV contains the test order", `${r.status}`); else ok("orders CSV download contains the test order");
r = await staff("GET", "/api/reports/dashboard");
if (r.status !== 200) fail("dashboard", `${r.status}`); else ok(`dashboard: ${r.body.waiting.count} order(s) waiting, ${r.body.lowStock.count} low-stock product(s)`);

console.log(`\nSMOKE TEST PASSED (${step} checks). Test records: customer ${email}, order ${orderNo}.`);
