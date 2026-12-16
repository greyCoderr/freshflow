// npm run inventory:reconcile — prints products whose stored stock does not match their movement history.
// Exit code 1 when anything is off, so it can run in a scheduled check. Never changes data.
import { prisma } from "../db.js";
import { reconcileInventory } from "../lib/reconcile.js";

const r = await reconcileInventory();
if (!r.mismatches.length) console.log(`Inventory reconcile: ${r.checked} products checked, all match their movements.`);
else {
  console.log(`Inventory reconcile: ${r.mismatches.length} of ${r.checked} products do NOT match their movements:`);
  for (const m of r.mismatches) console.log(`  #${m.productId} ${m.name}: stored physical ${m.stored.physical} / reserved ${m.stored.reserved}; movements say ${m.fromMovements.physical} / ${m.fromMovements.reserved}`);
}
await prisma.$disconnect();
process.exit(r.mismatches.length ? 1 : 0);
