import bcrypt from "bcryptjs";
import { PrismaClient } from "../src/generated/prisma/index.js";
import { seedRolesAndPermissions } from "../src/lib/access-seed.js";

const prisma = new PrismaClient();
async function main() {
  // 0014: in production the first admin password must come from ADMIN_PASSWORD (not the sample), and it must be changed at first sign-in.
  const production = (process.env.NODE_ENV || "production") === "production";
  const pw = process.env.ADMIN_PASSWORD ?? (production ? "" : "Admin2026!");
  if (production && (pw.length < 10 || ["Admin2026!", "FreshFlow2026!", "Demo-Pass-2026"].includes(pw))) {
    throw new Error("Set ADMIN_PASSWORD in .env to your own value (10+ characters) before seeding a production database.");
  }
  await seedRolesAndPermissions(prisma);
  const admin = await prisma.role.findUniqueOrThrow({ where: { name: "ADMIN" } });
  await prisma.user.upsert({ where: { email: "admin@freshflow.local" }, update: {},
    create: { roleId: admin.id, fullName: "System Administrator", email: "admin@freshflow.local", username: process.env.ADMIN_USERNAME ?? "admin",
      passwordHash: await bcrypt.hash(pw, 10), mustChangePassword: production } });

  // PLACEHOLDER catalog. Final products, units, prices, reorder levels = BFDC confirmation required.
  const items = [
    { name: "Fresh Milk", category: "Dairy", unit: "1 L bottle", priceCentavos: 9500, stock: 60, reorder: 15, description: "Fresh milk from BFDC member farms." },
    { name: "Soft Cheese", category: "Dairy", unit: "200 g pack", priceCentavos: 18000, stock: 40, reorder: 10, description: "Soft white cheese made at the BFDC plant." },
    { name: "Longganisa", category: "Non-dairy", unit: "500 g pack", priceCentavos: 22000, stock: 30, reorder: 8, description: "Local-style longganisa." },
  ];
  for (const i of items) {
    const exists = await prisma.product.findFirst({ where: { name: i.name } });
    if (exists) continue;
    await prisma.product.create({ data: { name: i.name, category: i.category, unit: i.unit, priceCentavos: i.priceCentavos, description: i.description,
      balance: { create: { physicalStock: i.stock, reservedStock: 0, reorderLevel: i.reorder } },
      movements: { create: { type: "STOCK_IN", quantity: i.stock, reference: "SEED-OPENING", reason: "Opening balance (seed)" } } } });
  }
  await prisma.setting.upsert({ where: { key: "delivery_enabled" }, update: {}, create: { key: "delivery_enabled", value: "false" } });
  await prisma.setting.upsert({ where: { key: "deduct_at" }, update: {}, create: { key: "deduct_at", value: "CONFIRMED" } });
  // BFDC-TBD (08): hours a New order may wait before it is rejected automatically and its stock released.
  await prisma.setting.upsert({ where: { key: "new_order_expiry_hours" }, update: {}, create: { key: "new_order_expiry_hours", value: "24" } });
  console.log("Seed complete.");
}
main().finally(() => prisma.$disconnect());
