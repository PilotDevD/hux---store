"use server";

import { revalidatePath } from "next/cache";
import { db } from "@/lib/db";
import { requireModule } from "@/lib/auth";
import { logAudit } from "@/lib/audit";
import { formatCents, parseReaisToCents } from "@/lib/money";
import { PAYMENT_METHOD_LABELS, SPLIT_PAYMENT_METHODS } from "@/lib/enums";

const payLabel = (m: string) => PAYMENT_METHOD_LABELS[m] ?? m;

/**
 * Registra um pagamento (valor livre) na conta de crediário de um cliente.
 * O crediário é uma conta aberta: o cliente abate o saldo quando quiser, no
 * valor que quiser. Se o pagamento quita o saldo, as vendas de crediário do
 * cliente passam a CONFIRMADO (entram como receita). Dinheiro entra no caixa.
 */
export async function registerCrediarioPaymentAction(
  customerId: string,
  amountReais: string,
  method: string,
  note?: string,
): Promise<{ ok: boolean; error?: string }> {
  const staff = await requireModule("crediario");
  if (!(SPLIT_PAYMENT_METHODS as readonly string[]).includes(method)) return { ok: false, error: "Forma de pagamento inválida." };
  const amount = parseReaisToCents(amountReais);
  if (amount <= 0) return { ok: false, error: "Informe um valor maior que zero." };

  const customer = await db.customer.findUnique({ where: { id: customerId } });
  if (!customer) return { ok: false, error: "Cliente não encontrado." };

  // Saldo atual = total comprado no crediário − já pago.
  const orders = await db.order.findMany({
    where: { customerId, paymentMethod: "CREDIARIO", status: { not: "CANCELADO" } },
    orderBy: { createdAt: "asc" },
  });
  const bought = orders.reduce((s, o) => s + o.total, 0);
  const paidAgg = await db.crediarioPayment.aggregate({ where: { customerId }, _sum: { amount: true } });
  const alreadyPaid = paidAgg._sum.amount ?? 0;
  const balance = bought - alreadyPaid;
  if (balance <= 0) return { ok: false, error: "Este cliente não tem saldo em aberto no crediário." };
  if (amount > balance) return { ok: false, error: `O valor excede o saldo devedor (${formatCents(balance)}).` };

  const newBalance = balance - amount;
  try {
    await db.$transaction(async (tx) => {
      await tx.crediarioPayment.create({
        data: { customerId, customerName: customer.name, amount, method, note: note?.trim() || null, userId: staff.id, userName: staff.displayName },
      });
      if (method === "DINHEIRO") {
        await tx.cashEntry.create({ data: { kind: "ENTRADA", amount, note: `Crediário — ${customer.name}`, userId: staff.id, userName: staff.displayName } });
      }
      // Quitou? Confirma as vendas de crediário (passam a contar como receita paga).
      if (newBalance <= 0) {
        for (const o of orders) {
          if (o.paymentStatus !== "CONFIRMADO") {
            await tx.order.update({ where: { id: o.id }, data: { paymentStatus: "CONFIRMADO", paidAt: o.paidAt ?? new Date() } });
            await tx.orderEvent.create({ data: { orderId: o.id, status: o.status, note: `Crediário quitado (${payLabel(method)}).` } });
          }
        }
      }
    });
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Erro ao registrar pagamento." };
  }
  await logAudit({
    staff, action: "PAYMENT", entity: "Crediario", entityId: customerId,
    summary: `Pagamento de crediário de ${customer.name}: ${formatCents(amount)} em ${payLabel(method)}${newBalance <= 0 ? " (quitou a conta)" : ` (saldo ${formatCents(newBalance)})`}`,
    meta: { customerId, amount, method },
  });
  revalidatePath("/backoffice/crediario");
  revalidatePath("/backoffice");
  return { ok: true };
}
