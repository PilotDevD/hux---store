import "server-only";
import { db } from "./db";

export type AmbassadorLite = { id: string; name: string; couponId: string | null; cashbackPct: number; email: string | null };

/** Find an active ambassador whose e-mail matches the customer's e-mail. */
export async function ambassadorByEmail(email: string | null | undefined): Promise<AmbassadorLite | null> {
  const e = (email ?? "").trim();
  if (!e) return null;
  const amb = await db.ambassador.findFirst({
    where: { active: true, email: { equals: e, mode: "insensitive" } },
    select: { id: true, name: true, couponId: true, cashbackPct: true, email: true },
  });
  return amb;
}

/** Find an active ambassador by id (used when staff picks one directly at the POS). */
export async function ambassadorById(id: string | null | undefined): Promise<AmbassadorLite | null> {
  if (!id) return null;
  return db.ambassador.findFirst({
    where: { id, active: true },
    select: { id: true, name: true, couponId: true, cashbackPct: true, email: true },
  });
}

/** Every active ambassador that currently has cashback to redeem (for the POS picker).
 *  Lets an ambassador redeem at the counter even without an e-mail on the sale. */
export async function ambassadorRedeemOptions(): Promise<{ id: string; name: string; code: string; email: string | null; balance: number }[]> {
  const ambs = await db.ambassador.findMany({
    where: { active: true },
    include: { coupon: { select: { code: true } } },
  });
  const out: { id: string; name: string; code: string; email: string | null; balance: number }[] = [];
  for (const a of ambs) {
    const balance = await ambassadorBalance({ id: a.id, name: a.name, couponId: a.couponId, cashbackPct: a.cashbackPct, email: a.email });
    if (balance > 0) out.push({ id: a.id, name: a.name, code: a.coupon?.code ?? "—", email: a.email, balance });
  }
  return out;
}

/** Cashback balance (cents) = earned on confirmed sales − already redeemed. */
export async function ambassadorBalance(amb: AmbassadorLite): Promise<number> {
  let earned = 0;
  if (amb.couponId) {
    const orders = await db.order.findMany({
      where: { couponId: amb.couponId, paymentStatus: "CONFIRMADO", status: { not: "CANCELADO" } },
      select: { subtotal: true, discountTotal: true },
    });
    earned = orders.reduce((s, o) => s + Math.round((o.subtotal - o.discountTotal) * (amb.cashbackPct / 100)), 0);
  }
  const redeemedRows = await db.order.findMany({
    where: { cashbackAmbassadorId: amb.id, status: { not: "CANCELADO" } },
    select: { cashbackUsed: true },
  });
  const redeemed = redeemedRows.reduce((s, o) => s + o.cashbackUsed, 0);
  return Math.max(0, earned - redeemed);
}

/** Balances for a set of customer e-mails (for the sale picker). */
export async function ambassadorBalancesByEmail(): Promise<{ email: string; balance: number }[]> {
  const ambs = await db.ambassador.findMany({
    where: { active: true, email: { not: null } },
    select: { id: true, name: true, couponId: true, cashbackPct: true, email: true },
  });
  const out: { email: string; balance: number }[] = [];
  for (const a of ambs) {
    if (!a.email) continue;
    const bal = await ambassadorBalance(a);
    if (bal > 0) out.push({ email: a.email, balance: bal });
  }
  return out;
}
