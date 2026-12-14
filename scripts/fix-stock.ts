// One-off production cleanup for the stock-desync bug. Two parts:
//  (1) Merge active duplicate (product,size,color) variants → one, summing stock.
//  (2) Reactivate variants that are inactive but still hold stock under an active
//      product (they "disappeared" from sale). If an active twin exists, move the
//      stock into it instead of reactivating a duplicate.
// Every stock move is recorded as a StockMovement so it stays auditable/reversible.
import { PrismaClient } from "@prisma/client";
const db = new PrismaClient();

const key = (size: string, color: string) => `${(size || "").toUpperCase().trim()}|${(color || "").toLowerCase().trim()}`;

async function main() {
  // ---- (1) merge active duplicates ----
  const active = await db.productVariant.findMany({ where: { active: true }, include: { product: { select: { name: true } } } });
  const groups = new Map<string, typeof active>();
  for (const v of active) {
    const k = `${v.productId}|${key(v.size, v.color)}`;
    const arr = groups.get(k) ?? []; arr.push(v); groups.set(k, arr);
  }
  let mergedGroups = 0;
  for (const [, arr] of groups) {
    if (arr.length < 2) continue;
    const counts = await Promise.all(arr.map((v) => db.orderItem.count({ where: { variantId: v.id } })));
    let keepIdx = 0;
    for (let i = 1; i < arr.length; i++) {
      if (counts[i] > counts[keepIdx] || (counts[i] === counts[keepIdx] && arr[i].createdAt < arr[keepIdx].createdAt)) keepIdx = i;
    }
    const keep = arr[keepIdx];
    const others = arr.filter((_, i) => i !== keepIdx);
    const addStock = others.reduce((s, v) => s + v.stock, 0);
    await db.$transaction(async (tx) => {
      for (const b of others) {
        if (b.stock > 0) {
          await tx.stockMovement.create({ data: { variantId: b.id, type: "SAIDA", qty: b.stock, reason: `Correção: merge de variante duplicada → ${keep.sku}` } });
          await tx.stockMovement.create({ data: { variantId: keep.id, type: "ENTRADA", qty: b.stock, reason: `Correção: merge de variante duplicada (de ${b.sku})` } });
        }
        await tx.productVariant.update({ where: { id: b.id }, data: { stock: 0, active: false } });
      }
      if (addStock > 0) await tx.productVariant.update({ where: { id: keep.id }, data: { stock: { increment: addStock } } });
    });
    mergedGroups++;
    console.log(`[MERGE] ${keep.product.name} ${keep.size}/${keep.color} → ${keep.sku} (+${addStock}); desativadas: ${others.map((o) => o.sku).join(", ")}`);
  }

  // ---- (2) reactivate / re-home orphaned stocked variants ----
  const ghosts = await db.productVariant.findMany({
    where: { active: false, stock: { gt: 0 }, product: { active: true } },
    include: { product: { select: { id: true, name: true, brand: true } } },
  });
  let reactivated = 0, rehomed = 0;
  for (const g of ghosts) {
    const twin = await db.productVariant.findFirst({
      where: { active: true, productId: g.productId, size: g.size, color: { equals: g.color, mode: "insensitive" } },
    });
    if (twin) {
      await db.$transaction(async (tx) => {
        await tx.stockMovement.create({ data: { variantId: g.id, type: "SAIDA", qty: g.stock, reason: `Correção: estoque movido p/ variante ativa ${twin.sku}` } });
        await tx.stockMovement.create({ data: { variantId: twin.id, type: "ENTRADA", qty: g.stock, reason: `Correção: estoque de variante órfã ${g.sku}` } });
        await tx.productVariant.update({ where: { id: twin.id }, data: { stock: { increment: g.stock } } });
        await tx.productVariant.update({ where: { id: g.id }, data: { stock: 0 } });
      });
      rehomed++;
      console.log(`[REHOME] ${g.product.brand} ${g.product.name} ${g.size}/${g.color}: ${g.stock}un ${g.sku} → ${twin.sku}`);
    } else {
      await db.productVariant.update({ where: { id: g.id }, data: { active: true } });
      reactivated++;
      console.log(`[REATIVA] ${g.product.brand} ${g.product.name} ${g.size}/${g.color} sku=${g.sku} stock=${g.stock}`);
    }
  }

  console.log(`\nResumo: grupos duplicados mesclados=${mergedGroups} | variantes reativadas=${reactivated} | estoque re-alocado=${rehomed}`);
}
main().catch((e) => { console.error(e); process.exit(1); }).finally(() => db.$disconnect());
