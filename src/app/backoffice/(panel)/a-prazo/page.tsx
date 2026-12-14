import type { Metadata } from "next";
import Link from "next/link";
import { CalendarClock, Wallet, AlertTriangle, HandCoins } from "lucide-react";
import { db } from "@/lib/db";
import { guardModule } from "@/lib/bo-guard";
import { parseJson, cn } from "@/lib/utils";
import { formatCents } from "@/lib/money";
import { PageHeader, StatCard } from "@/components/backoffice/bo-ui";
import { BoFilterBar } from "@/components/backoffice/bo-filter-bar";
import { AprazoManager, type AprazoOrder } from "@/components/backoffice/aprazo-manager";

export const metadata: Metadata = { title: "Vendas a prazo" };

type SP = Record<string, string | string[] | undefined>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export default async function AprazoPage({ searchParams }: { searchParams: Promise<SP> }) {
  await guardModule("aprazo");
  const sp = await searchParams;
  const f = first(sp.f) ?? "todos";
  const q = first(sp.q)?.trim().toLowerCase() ?? "";
  const now = new Date();

  const orders = await db.order.findMany({
    where: { paymentMethod: "A_PRAZO" },
    orderBy: { createdAt: "desc" },
    include: {
      customer: { select: { name: true } },
      installments: { orderBy: { seq: "asc" } },
    },
  });

  const rows: AprazoOrder[] = orders.map((o) => {
    const insts = o.installments;
    const count = insts.length;
    const paidCount = insts.filter((i) => i.status === "PAGO").length;
    const received = insts.filter((i) => i.status === "PAGO").reduce((s, i) => s + i.amount, 0);
    const balance = insts.filter((i) => i.status === "PENDENTE").reduce((s, i) => s + i.amount, 0);
    const overdueCount = insts.filter((i) => i.status === "PENDENTE" && i.dueDate < now).length;
    const nextDueInst = insts.filter((i) => i.status === "PENDENTE").sort((a, b) => +a.dueDate - +b.dueDate)[0];
    const fullyPaid = count > 0 && paidCount === count;
    return {
      number: o.number,
      customerName: o.customer?.name ?? parseJson<{ name?: string }>(o.customerSnapshot, {}).name ?? "Cliente",
      sellerName: o.soldByName ?? "—",
      createdAt: o.createdAt.toISOString(),
      total: o.total,
      downPayment: o.downPayment,
      received,
      balance,
      count,
      paidCount,
      overdueCount,
      nextDue: nextDueInst ? nextDueInst.dueDate.toISOString() : null,
      fullyPaid,
      installments: insts.map((i) => ({
        id: i.id, seq: i.seq, amount: i.amount, dueDate: i.dueDate.toISOString(),
        status: i.status, overdue: i.status === "PENDENTE" && i.dueDate < now,
      })),
    };
  });

  const byStatus =
    f === "abertas" ? rows.filter((r) => !r.fullyPaid)
    : f === "vencidas" ? rows.filter((r) => r.overdueCount > 0)
    : f === "quitadas" ? rows.filter((r) => r.fullyPaid)
    : rows;
  const filtered = q
    ? byStatus.filter((r) => `${r.customerName} ${r.sellerName} ${r.number}`.toLowerCase().includes(q))
    : byStatus;

  // Os cards do topo refletem o que está filtrado (cliente/status), não o geral.
  const aReceber = filtered.reduce((s, r) => s + r.balance, 0);
  const entradas = filtered.reduce((s, r) => s + r.downPayment, 0);
  const emAberto = filtered.filter((r) => !r.fullyPaid).length;
  const vencidas = filtered.reduce((s, r) => s + r.overdueCount, 0);
  const isFiltered = f !== "todos" || !!q;

  const filters = [
    { id: "todos", label: "Todas" },
    { id: "abertas", label: "Em aberto" },
    { id: "vencidas", label: "Com atraso" },
    { id: "quitadas", label: "Quitadas" },
  ];

  return (
    <>
      <PageHeader
        eyebrow="Financeiro"
        title="Vendas a prazo"
        subtitle="Crediário próprio: entrada, parcelas e recebimentos. Lance novas vendas a prazo pela tela de Vendas."
      />

      <div className="mb-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label={isFiltered ? "A receber (filtrado)" : "A receber"} value={formatCents(aReceber)} icon={Wallet} tone="warning" />
        <StatCard label={isFiltered ? "Parcelas vencidas (filtrado)" : "Parcelas vencidas"} value={String(vencidas)} icon={AlertTriangle} tone="negative" />
        <StatCard label={isFiltered ? "Entradas (filtrado)" : "Entradas recebidas"} value={formatCents(entradas)} icon={HandCoins} tone="positive" />
        <StatCard label={isFiltered ? "Vendas no filtro" : "Crediários em aberto"} value={String(emAberto)} icon={CalendarClock} tone="info" />
      </div>

      <div className="mb-4 flex flex-wrap gap-2">
        {filters.map((x) => {
          const params = new URLSearchParams();
          if (x.id !== "todos") params.set("f", x.id);
          if (q) params.set("q", q);
          const href = params.toString() ? `/backoffice/a-prazo?${params.toString()}` : "/backoffice/a-prazo";
          return (
            <Link
              key={x.id}
              href={href}
              className={cn("chip transition-colors", f === x.id ? "border-orange bg-orange/10 text-orange" : "hover:border-ink-soft")}
            >
              {x.label}
            </Link>
          );
        })}
      </div>

      <BoFilterBar searchPlaceholder="Buscar por cliente, vendedor ou nº da venda…" />

      <AprazoManager orders={filtered} />
    </>
  );
}
