import type { Metadata } from "next";
import { BookUser, Wallet, Users, HandCoins } from "lucide-react";
import { db } from "@/lib/db";
import { guardModule } from "@/lib/bo-guard";
import { parseJson } from "@/lib/utils";
import { formatCents } from "@/lib/money";
import { PageHeader, StatCard } from "@/components/backoffice/bo-ui";
import { BoFilterBar } from "@/components/backoffice/bo-filter-bar";
import { CrediarioManager, type CrediarioClient } from "@/components/backoffice/crediario-manager";

export const metadata: Metadata = { title: "Crediário" };

type SP = Record<string, string | string[] | undefined>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export default async function CrediarioPage({ searchParams }: { searchParams: Promise<SP> }) {
  await guardModule("crediario");
  const sp = await searchParams;
  const q = first(sp.q)?.trim().toLowerCase() ?? "";

  // Vendas lançadas no crediário (conta aberta por cliente).
  const orders = await db.order.findMany({
    where: { paymentMethod: "CREDIARIO", status: { not: "CANCELADO" } },
    orderBy: { createdAt: "desc" },
    include: { customer: { select: { id: true, name: true, phone: true } }, items: { select: { productName: true, qty: true } } },
  });
  const payments = await db.crediarioPayment.findMany({ orderBy: { createdAt: "desc" } });

  // Agrupa por cliente (customerId; fallback para o nome do snapshot).
  const map = new Map<string, CrediarioClient>();
  const keyOf = (customerId: string | null, name: string) => customerId ?? `nome:${name.toLowerCase()}`;

  for (const o of orders) {
    const name = o.customer?.name ?? parseJson<{ name?: string }>(o.customerSnapshot, {}).name ?? "Cliente";
    const key = keyOf(o.customerId, name);
    let c = map.get(key);
    if (!c) {
      c = { customerId: o.customerId ?? "", name, phone: o.customer?.phone ?? parseJson<{ phone?: string }>(o.customerSnapshot, {}).phone ?? null, totalBought: 0, totalPaid: 0, balance: 0, orders: [], payments: [] };
      map.set(key, c);
    }
    c.totalBought += o.total;
    c.orders.push({
      number: o.number,
      total: o.total,
      createdAt: o.createdAt.toISOString(),
      paid: o.paymentStatus === "CONFIRMADO",
      summary: o.items.map((i) => `${i.qty}x ${i.productName}`).join(", "),
    });
  }
  for (const p of payments) {
    // Casa pagamento ao grupo do cliente por customerId.
    const c = [...map.values()].find((x) => x.customerId && x.customerId === p.customerId);
    if (!c) continue;
    c.totalPaid += p.amount;
    c.payments.push({ amount: p.amount, method: p.method, note: p.note, createdAt: p.createdAt.toISOString(), userName: p.userName ?? "—" });
  }
  for (const c of map.values()) c.balance = c.totalBought - c.totalPaid;

  // Clientes com saldo devedor primeiro, depois os quitados (maior dívida no topo).
  let clients = [...map.values()].sort((a, b) => b.balance - a.balance || b.totalBought - a.totalBought);
  if (q) clients = clients.filter((c) => `${c.name} ${c.phone ?? ""}`.toLowerCase().includes(q));

  const aReceber = clients.reduce((s, c) => s + Math.max(0, c.balance), 0);
  const comSaldo = clients.filter((c) => c.balance > 0).length;
  const vendido = clients.reduce((s, c) => s + c.totalBought, 0);
  const recebido = clients.reduce((s, c) => s + c.totalPaid, 0);

  return (
    <>
      <PageHeader
        eyebrow="Financeiro"
        title="Crediário"
        subtitle="Conta aberta por cliente: o cliente compra ao longo do mês e paga valores livres quando quiser. Lance vendas no crediário pela tela de Vendas (forma de pagamento “Crediário”)."
      />

      <div className="mb-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="A receber (saldo devedor)" value={formatCents(aReceber)} icon={Wallet} tone="warning" />
        <StatCard label="Clientes com saldo" value={String(comSaldo)} icon={Users} tone="info" />
        <StatCard label="Vendido no crediário" value={formatCents(vendido)} icon={BookUser} tone="default" />
        <StatCard label="Já recebido" value={formatCents(recebido)} icon={HandCoins} tone="positive" />
      </div>

      <BoFilterBar searchPlaceholder="Buscar cliente por nome ou telefone…" />

      <CrediarioManager clients={clients} />
    </>
  );
}
