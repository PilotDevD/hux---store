"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { db } from "@/lib/db";
import { requireModule } from "@/lib/auth";
import { logAudit } from "@/lib/audit";
import { computePrice, getActivePromotions } from "@/lib/pricing";
import { validateCoupon } from "@/lib/coupon";
import { ambassadorByEmail, ambassadorById, ambassadorBalance } from "@/lib/cashback";
import { feeForSale, netAfterFee, type InstallmentFee } from "@/lib/card-machine-fee";
import { parseReaisToCents, formatCents } from "@/lib/money";
import { onlyDigits, parseJson, parseDateInput } from "@/lib/utils";
import { MANUAL_PAYMENT_METHODS, SPLIT_PAYMENT_METHODS } from "@/lib/enums";

/** Validate a coupon for a physical sale (no customer, no shipping). */
export async function validateSaleCouponAction(
  code: string,
  subtotalCents: number,
): Promise<{ ok: boolean; error?: string; code?: string; type?: string; value?: number; minOrder?: number; discountCents?: number; description?: string }> {
  await requireModule("vendas");
  const res = await validateCoupon(code, Math.max(0, Math.round(subtotalCents)), null);
  if (!res.ok) return { ok: false, error: res.error };
  if (res.type === "FREE_SHIPPING") return { ok: false, error: "Cupom de frete grátis não se aplica a vendas físicas (sem frete)." };
  const coupon = await db.coupon.findUnique({ where: { code: res.code! } });
  return {
    ok: true, code: res.code, type: res.type, value: coupon?.value ?? 0,
    minOrder: coupon?.minOrder ?? 0, discountCents: res.discountCents ?? 0, description: res.description,
  };
}

function manualOrderNumber(): string {
  const yy = new Date().getFullYear().toString().slice(-2);
  return `HUX${yy}-V${Math.floor(100000 + Math.random() * 900000)}`;
}

/** Split a financed amount into N monthly parcelas (remainder on the last). */
function buildAprazoPlan(financedCents: number, parcelas: number, firstDue: Date) {
  const n = Math.max(1, Math.min(24, Math.floor(parcelas || 1)));
  const base = Math.floor(financedCents / n);
  const plan: { seq: number; amount: number; dueDate: Date }[] = [];
  for (let i = 0; i < n; i++) {
    const amount = i === n - 1 ? financedCents - base * (n - 1) : base;
    const due = new Date(firstDue);
    due.setMonth(firstDue.getMonth() + i);
    due.setHours(23, 59, 59, 0);
    plan.push({ seq: i + 1, amount, dueDate: due });
  }
  return plan;
}

const schema = z.object({
  customerId: z.string().optional(),        // cliente existente (base de clientes)
  customerName: z.string().optional(),      // novo cliente (balcão)
  customerPhone: z.string().optional(),
  customerEmail: z.string().optional(),
  sellerId: z.string().optional(),
  paymentMethod: z.enum([...MANUAL_PAYMENT_METHODS, "MULTIPLO", "CREDIARIO"]),
  cardInstallments: z.coerce.number().int().min(1).max(12).optional(),
  // Pagamento dividido (item 2): quando paymentMethod === "MULTIPLO".
  payments: z.array(z.object({
    method: z.enum(SPLIT_PAYMENT_METHODS),
    amount: z.string(),
    installments: z.coerce.number().int().min(1).max(12).optional(),
  })).optional(),
  discount: z.string().optional(),
  couponCode: z.string().optional(),
  cardMachineId: z.string().optional(),
  cashbackUse: z.string().optional(),
  cashbackAmbassadorId: z.string().optional(), // embaixador escolhido no balcão p/ resgate
  note: z.string().optional(),
  // Vendas a prazo (crediário)
  downPayment: z.string().optional(),
  aprazoParcelas: z.coerce.number().int().min(1).max(24).optional(),
  firstDueDate: z.string().optional(),
  items: z.array(z.object({ variantId: z.string().min(1), qty: z.coerce.number().int().positive() })).min(1, "Adicione ao menos um item."),
});

export async function createManualSaleAction(input: z.input<typeof schema>): Promise<{ ok: boolean; error?: string; number?: string }> {
  const staff = await requireModule("vendas");
  const parsed = schema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.errors[0]?.message ?? "Dados inválidos." };
  const d = parsed.data;

  // Resolve / create the customer so physical-sale buyers land in the Clientes base.
  let resolvedCustomerId: string | null = null;
  let snapName = "";
  let snapPhone: string | null = null;
  let snapEmail = "";
  let createCustomer: { name: string; email: string | null; phone: string | null } | null = null;
  if (d.customerId) {
    const c = await db.customer.findUnique({ where: { id: d.customerId } });
    if (!c) return { ok: false, error: "Cliente selecionado não encontrado." };
    resolvedCustomerId = c.id; snapName = c.name; snapPhone = c.phone ?? null; snapEmail = c.email ?? "";
  } else {
    const name = (d.customerName ?? "").trim();
    if (name.length < 2) return { ok: false, error: "Informe o cliente (selecione um existente ou cadastre um novo)." };
    const email = d.customerEmail?.trim().toLowerCase() || null;
    const phone = d.customerPhone?.trim() ? onlyDigits(d.customerPhone) : null;
    const existing = email ? await db.customer.findUnique({ where: { email } }) : null;
    if (existing) { resolvedCustomerId = existing.id; snapName = existing.name; snapPhone = existing.phone ?? null; snapEmail = existing.email ?? ""; }
    else { createCustomer = { name, email, phone }; snapName = name; snapPhone = phone; snapEmail = email ?? ""; }
  }

  const promos = await getActivePromotions();
  const lines: { variantId: string; brand: string; productName: string; type: string; size: string; color: string; sku: string; unitPrice: number; unitCost: number; qty: number }[] = [];
  for (const it of d.items) {
    const v = await db.productVariant.findUnique({ where: { id: it.variantId }, include: { product: true } });
    if (!v || !v.active) return { ok: false, error: "Produto indisponível." };
    if (v.stock < it.qty) return { ok: false, error: `Estoque insuficiente para ${v.product.name} (${v.size}/${v.color}).` };
    const { price } = computePrice(v.product, promos);
    lines.push({ variantId: v.id, brand: v.product.brand, productName: v.product.name, type: v.product.type, size: v.size, color: v.color, sku: v.sku, unitPrice: v.priceOverride ?? price, unitCost: v.cost, qty: it.qty });
  }

  const subtotal = lines.reduce((s, l) => s + l.unitPrice * l.qty, 0);

  // --- coupon (validated server-side, same rules as the online checkout) ---
  let couponDiscount = 0;
  let couponId: string | null = null;
  let couponCode: string | null = null;
  if (d.couponCode && d.couponCode.trim()) {
    const res = await validateCoupon(d.couponCode, subtotal, null);
    if (!res.ok) return { ok: false, error: res.error ?? "Cupom inválido." };
    if (res.type === "FREE_SHIPPING") return { ok: false, error: "Cupom de frete grátis não se aplica a vendas físicas (sem frete)." };
    couponDiscount = res.discountCents ?? 0;
    couponId = res.couponId ?? null;
    couponCode = res.code ?? null;
  }

  const manualDiscount = d.discount ? parseReaisToCents(d.discount) : 0;
  const discountTotal = Math.min(subtotal, couponDiscount + manualDiscount);
  let total = subtotal - discountTotal;

  // --- cashback de embaixador (resgate) ---
  // O embaixador pode ser escolhido diretamente no balcão (por id) — assim ele
  // resgata mesmo sem e-mail casado no cadastro do cliente. Fallback: casar por e-mail.
  let cashbackApplied = 0;
  let cashbackAmbassadorId: string | null = null;
  if (d.cashbackUse) {
    const amb = (await ambassadorById(d.cashbackAmbassadorId)) ?? (snapEmail ? await ambassadorByEmail(snapEmail) : null);
    if (amb) {
      const balance = await ambassadorBalance(amb);
      cashbackApplied = Math.max(0, Math.min(parseReaisToCents(d.cashbackUse), balance, total));
      if (cashbackApplied > 0) cashbackAmbassadorId = amb.id;
    }
  }
  total = total - cashbackApplied;

  const isSplit = d.paymentMethod === "MULTIPLO";

  // --- maquininha: taxa + líquido (apenas em venda de forma única) ---
  let cardMachineId: string | null = null;
  let cardFeePct: number | null = null;
  let netReceived: number | null = null;
  const isCrediario = d.paymentMethod === "CREDIARIO";
  if (d.cardMachineId && !isSplit && !isCrediario) {
    const m = await db.cardMachine.findUnique({ where: { id: d.cardMachineId } });
    if (m && m.active) {
      const opt = { id: m.id, name: m.name, provider: m.provider, debitFee: m.debitFee, creditFee: m.creditFee, pixFee: m.pixFee, installmentFees: parseJson<InstallmentFee[]>(m.installmentFees, []) };
      cardFeePct = feeForSale(opt, d.paymentMethod, d.paymentMethod === "CARTAO" ? (d.cardInstallments ?? 1) : 1);
      netReceived = netAfterFee(total, cardFeePct);
      cardMachineId = m.id;
    }
  }

  const costTotal = lines.reduce((s, l) => s + l.unitCost * l.qty, 0);
  const number = manualOrderNumber();

  // --- a prazo (crediário) setup ---
  const isAprazo = d.paymentMethod === "A_PRAZO";

  // --- pagamento dividido (item 2) ---
  // payRows = as formas efetivas do pedido. Para forma única (não a prazo),
  // gravamos 1 linha = total, assim recibo/relatórios leem sempre de OrderPayment.
  let payRows: { method: string; amount: number; installments: number | null }[] = [];
  if (isSplit) {
    const rows = (d.payments ?? [])
      .map((p) => ({ method: p.method, amount: parseReaisToCents(p.amount), installments: p.method === "CARTAO" ? (p.installments ?? 1) : null }))
      .filter((r) => r.amount > 0);
    if (rows.length < 2) return { ok: false, error: "No pagamento dividido, informe ao menos 2 formas com valor." };
    const sum = rows.reduce((s, r) => s + r.amount, 0);
    if (sum !== total) return { ok: false, error: `A soma das formas (${formatCents(sum)}) deve ser igual ao total da venda (${formatCents(total)}).` };
    payRows = rows;
  } else if (!isAprazo && !isCrediario) {
    payRows = [{ method: d.paymentMethod, amount: total, installments: d.paymentMethod === "CARTAO" ? (d.cardInstallments ?? 1) : null }];
  }
  const cashPortion = payRows.filter((r) => r.method === "DINHEIRO").reduce((s, r) => s + r.amount, 0);
  const splitCardInstallments = isSplit ? (payRows.find((r) => r.method === "CARTAO")?.installments ?? null) : null;
  let entrada = 0;
  let aprazoPlan: { seq: number; amount: number; dueDate: Date }[] = [];
  if (isAprazo) {
    entrada = Math.max(0, Math.min(total, d.downPayment ? parseReaisToCents(d.downPayment) : 0));
    const financed = total - entrada;
    if (financed <= 0) return { ok: false, error: "Para venda a prazo, a entrada deve ser menor que o total." };
    const firstDue = parseDateInput(d.firstDueDate) ?? (() => { const dt = new Date(); dt.setMonth(dt.getMonth() + 1); return dt; })();
    if (isNaN(firstDue.getTime())) return { ok: false, error: "Data do primeiro vencimento inválida." };
    aprazoPlan = buildAprazoPlan(financed, d.aprazoParcelas ?? 1, firstDue);
  }

  let seller = null as { id: string; displayName: string } | null;
  if (d.sellerId) {
    const u = await db.user.findUnique({ where: { id: d.sellerId } });
    if (u) seller = { id: u.id, displayName: u.displayName };
  }
  seller = seller ?? { id: staff.id, displayName: staff.displayName };

  try {
    await db.$transaction(async (tx) => {
      if (createCustomer) {
        const nc = await tx.customer.create({
          data: { name: createCustomer.name, email: createCustomer.email, phone: createCustomer.phone, origin: "BALCAO" },
        });
        resolvedCustomerId = nc.id;
      }
      for (const l of lines) {
        const fresh = await tx.productVariant.findUnique({ where: { id: l.variantId } });
        if (!fresh || fresh.stock < l.qty) throw new Error(`Estoque insuficiente para ${l.productName}.`);
        await tx.productVariant.update({ where: { id: l.variantId }, data: { stock: { decrement: l.qty } } });
        await tx.stockMovement.create({ data: { variantId: l.variantId, type: "SAIDA", qty: l.qty, reason: `Venda física ${number}`, orderId: null, userId: staff.id } });
      }
      await tx.order.create({
        data: {
          number, customerId: resolvedCustomerId, channel: "MANUAL",
          status: isAprazo || isCrediario ? "ENTREGUE" : "PAGO",
          paymentMethod: d.paymentMethod,
          paymentStatus: isAprazo || isCrediario ? "PENDENTE" : "CONFIRMADO",
          cardInstallments: d.paymentMethod === "CARTAO" ? (d.cardInstallments ?? 1) : splitCardInstallments,
          downPayment: isAprazo ? entrada : 0,
          couponId, couponCode,
          cashbackUsed: cashbackApplied, cashbackAmbassadorId,
          cardMachineId, cardFeePct, netReceived,
          subtotal, discountTotal, shippingTotal: 0, total, costTotal,
          shippingLabel: "Venda física / balcão", addressSnapshot: "{}",
          customerSnapshot: JSON.stringify({ name: snapName, email: snapEmail, phone: snapPhone }),
          paidAt: isAprazo || isCrediario ? null : new Date(),
          handledById: staff.id, soldByUserId: seller.id, soldByName: seller.displayName,
          notes: d.note || null,
          items: { create: lines.map((l) => ({ variantId: l.variantId, brand: l.brand, productName: l.productName, type: l.type, size: l.size, color: l.color, sku: l.sku, unitPrice: l.unitPrice, unitCost: l.unitCost, qty: l.qty, lineTotal: l.unitPrice * l.qty })) },
          events: {
            create: [{
              status: isAprazo || isCrediario ? "ENTREGUE" : "PAGO",
              note: isAprazo
                ? `Venda a prazo. Entrada ${formatCents(entrada)} + ${aprazoPlan.length}x. Produto entregue ao cliente.`
                : isCrediario
                  ? `Venda no crediário de ${snapName}. Lançada na conta do cliente (${formatCents(total)}).`
                  : "Venda física registrada.",
            }],
          },
          installments: isAprazo && aprazoPlan.length
            ? { create: aprazoPlan.map((p) => ({ seq: p.seq, amount: p.amount, dueDate: p.dueDate, status: "PENDENTE" })) }
            : undefined,
          payments: payRows.length
            ? { create: payRows.map((r) => ({ kind: "PAGAMENTO", method: r.method, amount: r.amount, installments: r.installments, userId: staff.id, userName: staff.displayName })) }
            : undefined,
        },
      });
      if (couponId) {
        await tx.coupon.update({ where: { id: couponId }, data: { usedCount: { increment: 1 } } });
      }
      // Caixa: a parcela em dinheiro da venda entra automaticamente no caixa físico
      // (em venda dividida, só a parte paga em dinheiro).
      if (!isAprazo && !isCrediario && cashPortion > 0) {
        await tx.cashEntry.create({
          data: { kind: "ENTRADA", amount: cashPortion, note: `Venda ${number} (dinheiro)`, userId: staff.id, userName: staff.displayName },
        });
      }
    });
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Erro ao registrar venda." };
  }
  await logAudit({
    staff, action: "SALE", entity: "Venda", entityId: number,
    summary: isAprazo
      ? `Venda a prazo ${number} — ${snapName} (${formatCents(total)}, entrada ${formatCents(entrada)}, ${aprazoPlan.length}x), vendedor ${seller.displayName}`
      : isCrediario
      ? `Venda no crediário ${number} — ${snapName} (${formatCents(total)}), vendedor ${seller.displayName}`
      : isSplit
        ? `Venda física ${number} — ${snapName} (${formatCents(total)}, dividido: ${payRows.map((r) => `${r.method.toLowerCase()} ${formatCents(r.amount)}`).join(" + ")}${cashbackApplied > 0 ? `, cashback ${formatCents(cashbackApplied)}` : ""}), vendedor ${seller.displayName}`
        : `Venda física ${number} — ${snapName} (${formatCents(total)}, ${d.paymentMethod === "DINHEIRO" ? "dinheiro" : d.paymentMethod.toLowerCase()}${cashbackApplied > 0 ? `, cashback ${formatCents(cashbackApplied)}` : ""}), vendedor ${seller.displayName}`,
  });
  revalidatePath("/backoffice/clientes");
  revalidatePath("/backoffice/vendas");
  revalidatePath("/backoffice/a-prazo");
  revalidatePath("/backoffice/crediario");
  revalidatePath("/backoffice/pedidos");
  revalidatePath("/backoffice/estoque");
  revalidatePath("/backoffice");
  return { ok: true, number };
}
