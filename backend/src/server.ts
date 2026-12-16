import { createApp } from "./app.js";
import { loadEnv } from "./env.js";
import { startOrderExpiryJob } from "./services/expiry.js";
const env = loadEnv();
createApp(env).listen(env.PORT, () => console.log(`FreshFlow API on :${env.PORT}`));
// Stale reservations: New orders older than new_order_expiry_hours are rejected and their stock released.
if (env.ORDER_EXPIRY_JOB === "on") startOrderExpiryJob();
