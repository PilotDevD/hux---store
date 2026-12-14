"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { BookUser, Loader2, Check, ChevronDown, HandCoins } from "lucide-react";
import { registerCrediarioPaymentAction } from "@/app/actions/backoffice-crediario";
import { EmptyState } from "./bo-ui";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/components/ui/toast";
import { formatCents } from "@/lib/money";
import { formatDate } from "@/lib/utils";
import { SPLIT_PAYMENT_METHODS, PAYMENT_METHOD_LABELS } from "@/lib/enums";

export type CrediarioClient = {
  customerId: string;
  name: string;
  phone: string | null;
  totalBought: number;
  totalPaid: number;
  balance: number;
  orders: { number: string; total: number; createdAt: string; paid: boolean; summary: string }[];
  payments: { amount: number; method: string; note: string | null; createdAt: string; userName: string }[];
};

export function CrediarioManager({ clients }: { clients: CrediarioClient[] }) {
  const router = useRouter();
  const { toast } = useToast();
  const [openId, setOpenId] = useState<string | null>(null);
  const [payId, setPayId] = useState<string | null>(null);
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState("DINHEIRO");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState<string | null>(null);

  const keyOf = (c: CrediarioClient) => c.customerId || `nome:${c.name.toLowerCase()}`;

  function openPay(c: CrediarioClient) {
    setPayId(keyOf(c)); setAmount((Math.max(0, c.balance) / 100).toFixed(2).replace(".", ",")); setMethod("DINHEIRO"); setNote("");
  }
  async function confirmPay(c: CrediarioClient) {
    if (!c.customerId) return toast("Cliente sem cadastro — não é possível registrar pagamento.", "error");
    setBusy(keyOf(c));
    const res = await registerCrediarioPaymentAction(c.customerId, amount, method, note);
    setBusy(null);
    if (res.ok) { toast("Pagamento registrado no crediário.", "success"); setPayId(null); router.refresh(); }
    else toast(res.error ?? "Erro.", "error");
  }

  if (clients.length === 0) {
    return <EmptyState icon={BookUser} title="Nenhum crediário" hint="Lance uma venda com forma de pagamento “Crediário” na tela de Vendas para abrir a conta de um cliente." />;
  }

  return (
    <div className="card divide-y divide-line">
      {clients.map((c) => {
        const key = keyOf(c);
        const expanded = openId === key;
        const devedor = c.balance > 0;
        return (
          <div key={key} className="px-5 py-4">
            <div className="flex flex-wrap items-center gap-4">
              <button onClick={() => setOpenId(expanded ? null : key)} className="flex min-w-0 flex-1 items-center gap-3 text-left">
                <ChevronDown size={16} className={`shrink-0 text-faint transition-transform ${expanded ? "rotate-180" : ""}`} />
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="truncate font-semibold">{c.name}</p>
                    <Badge tone={devedor ? "warning" : "success"}>{devedor ? `Deve ${formatCents(c.balance)}` : "Quitado"}</Badge>
                  </div>
                  <p className="font-mono text-xs text-muted">
                    {c.phone ? `${c.phone} · ` : ""}Comprou {formatCents(c.totalBought)} · Pagou {formatCents(c.totalPaid)} · {c.orders.length} venda(s)
                  </p>
                </div>
              </button>
              {devedor && (
                <button onClick={() => openPay(c)} disabled={busy === key} className="btn btn-primary px-3 py-2 text-xs">
                  {busy === key ? <Loader2 size={13} className="animate-spin" /> : <HandCoins size={13} />} Registrar pagamento
                </button>
              )}
            </div>

            {payId === key && (
              <div className="mt-3 flex flex-wrap items-end gap-2 rounded-lg border border-line bg-void p-3">
                <label className="text-xs text-muted">Valor (R$)
                  <input className="field mt-1 w-28 py-2 text-sm" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0,00" inputMode="decimal" autoFocus />
                </label>
                <label className="text-xs text-muted">Forma
                  <select className="field mt-1 w-40 py-2 text-sm" value={method} onChange={(e) => setMethod(e.target.value)}>
                    {SPLIT_PAYMENT_METHODS.map((m) => <option key={m} value={m}>{PAYMENT_METHOD_LABELS[m]}</option>)}
                  </select>
                </label>
                <label className="min-w-40 flex-1 text-xs text-muted">Observação (opcional)
                  <input className="field mt-1 py-2 text-sm" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Ex.: pagou parte da conta" />
                </label>
                <button onClick={() => confirmPay(c)} disabled={busy === key} className="btn btn-primary px-3 py-2 text-xs">
                  {busy === key ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />} Confirmar
                </button>
                <button onClick={() => setPayId(null)} className="btn btn-ghost px-3 py-2 text-xs">Cancelar</button>
                <p className="w-full text-xs text-faint">Saldo devedor atual: {formatCents(c.balance)}. Dinheiro entra no caixa. Ao quitar, as vendas passam a confirmadas.</p>
              </div>
            )}

            {expanded && (
              <div className="mt-3 grid gap-4 rounded-lg border border-line bg-void p-3 md:grid-cols-2">
                <div>
                  <p className="eyebrow mb-2">Compras no crediário</p>
                  <ul className="space-y-1.5 text-sm">
                    {c.orders.map((o) => (
                      <li key={o.number} className="flex items-start justify-between gap-2">
                        <span className="min-w-0">
                          <span className="font-mono text-xs text-muted">{o.number}</span> · {formatDate(o.createdAt)}
                          {o.summary ? <span className="block truncate text-xs text-ink-soft">{o.summary}</span> : null}
                        </span>
                        <span className="shrink-0 text-right">
                          <span className="font-mono">{formatCents(o.total)}</span>
                          {o.paid && <Badge tone="success" >pago</Badge>}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
                <div>
                  <p className="eyebrow mb-2">Pagamentos</p>
                  {c.payments.length === 0 ? (
                    <p className="text-sm text-muted">Nenhum pagamento registrado ainda.</p>
                  ) : (
                    <ul className="space-y-1.5 text-sm">
                      {c.payments.map((p, i) => (
                        <li key={i} className="flex items-start justify-between gap-2">
                          <span className="min-w-0">
                            {formatDate(p.createdAt)} · {PAYMENT_METHOD_LABELS[p.method] ?? p.method}
                            {p.note ? <span className="block truncate text-xs text-ink-soft">{p.note}</span> : null}
                            <span className="block text-xs text-faint">por {p.userName}</span>
                          </span>
                          <span className="shrink-0 font-mono text-positive">{formatCents(p.amount)}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
