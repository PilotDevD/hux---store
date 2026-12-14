"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Plus, Loader2, Bookmark, Check, X, Search, Ticket } from "lucide-react";
import {
  createReservationAction, closeReservationAction, cancelReservationAction, markReservationPaidAction,
} from "@/app/actions/backoffice-reservas";
import { validateSaleCouponAction } from "@/app/actions/backoffice-vendas";
import { Modal } from "./modal";
import { EmptyState } from "./bo-ui";
import { CustomerAutocomplete, type CustomerLite } from "./customer-autocomplete";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/components/ui/toast";
import { formatCents } from "@/lib/money";
import { formatDate, cn } from "@/lib/utils";
import { MANUAL_PAYMENT_METHODS, PAYMENT_METHOD_LABELS } from "@/lib/enums";

export type VariantOption = {
  id: string; label: string; brand: string; stock: number; price: number; search?: string;
};
export type ReservationItemRow = { productName: string; brand: string; size: string; color: string; qty: number; unitPrice: number };
export type ReservationRow = {
  id: string; productName: string; brand: string; size: string; color: string;
  qty: number; unitPrice: number; customerName: string; customerPhone: string | null;
  notes: string | null; status: string; orderNumber: string | null; createdAt: string;
  paid: boolean; paidMethod: string | null;
  items: ReservationItemRow[]; total: number;
};

export function ReservasManager({
  reservations,
  variants,
  customers,
}: {
  reservations: ReservationRow[];
  variants: VariantOption[];
  customers: CustomerLite[];
}) {
  const router = useRouter();
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const [search, setSearch] = useState("");
  const [cart, setCart] = useState<{ v: VariantOption; qty: number }[]>([]);
  const [customerName, setCustomerName] = useState("");
  const [customerPhone, setCustomerPhone] = useState("");
  const [notes, setNotes] = useState("");

  const filtered = useMemo(() => {
    if (!search.trim()) return variants.slice(0, 30);
    const q = search.toLowerCase();
    return variants.filter((v) => (v.search ?? v.label).toLowerCase().includes(q)).slice(0, 30);
  }, [search, variants]);

  const addToCart = (v: VariantOption) => { setCart((c) => (c.some((x) => x.v.id === v.id) ? c : [...c, { v, qty: 1 }])); setSearch(""); };
  const setCartQty = (id: string, q: number) => setCart((c) => c.map((x) => (x.v.id === id ? { ...x, qty: Math.max(1, Math.min(x.v.stock, q)) } : x)));
  const removeFromCart = (id: string) => setCart((c) => c.filter((x) => x.v.id !== id));
  const cartTotal = cart.reduce((s, x) => s + x.v.price * x.qty, 0);

  function reset() {
    setCart([]); setSearch(""); setCustomerName(""); setCustomerPhone(""); setNotes("");
  }

  async function create() {
    if (cart.length === 0) return toast("Adicione ao menos um produto.", "error");
    if (!customerName.trim()) return toast("Informe o cliente.", "error");
    setBusy(true);
    const res = await createReservationAction({ items: cart.map((x) => ({ variantId: x.v.id, qty: x.qty })), customerName, customerPhone, notes });
    setBusy(false);
    if (res.ok) { toast("Reserva criada. Estoque provisionado.", "success"); setOpen(false); reset(); router.refresh(); }
    else toast(res.error ?? "Erro.", "error");
  }

  const [rowBusy, setRowBusy] = useState<string | null>(null);
  // Qual linha está com o seletor de forma de pagamento aberto, e para qual ação.
  const [payFor, setPayFor] = useState<{ id: string; mode: "fechar" | "pagar" } | null>(null);
  const [payMethod, setPayMethod] = useState("DINHEIRO");

  // Fechar venda com PDV completo (cupom, desconto, pagamento dividido).
  const [closeRow, setCloseRow] = useState<ReservationRow | null>(null);
  const [cCoupon, setCCoupon] = useState<{ code: string; type: string; value: number; minOrder: number; description?: string } | null>(null);
  const [cCouponInput, setCCouponInput] = useState("");
  const [cCouponBusy, setCCouponBusy] = useState(false);
  const [cDiscount, setCDiscount] = useState("");
  const [cMethod, setCMethod] = useState("DINHEIRO");
  const [cSplit, setCSplit] = useState<{ method: string; amount: string; installments: string }[]>([
    { method: "DINHEIRO", amount: "", installments: "1" },
    { method: "DEBITO", amount: "", installments: "1" },
  ]);
  const toCents = (s: string) => { const n = Number(String(s).trim().replace(/\./g, "").replace(",", ".")); return isNaN(n) ? 0 : Math.round(n * 100); };

  const cSub = closeRow?.total ?? 0;
  const cCouponCents = (() => {
    if (!cCoupon || cSub <= 0 || cSub < cCoupon.minOrder) return 0;
    if (cCoupon.type === "PERCENT") return Math.round(cSub * (cCoupon.value / 100));
    if (cCoupon.type === "FIXED") return Math.min(cCoupon.value, cSub);
    return 0;
  })();
  const cDiscCents = Math.min(cSub, cCouponCents + toCents(cDiscount));
  const cTotal = Math.max(0, cSub - cDiscCents);
  const cIsSplit = cMethod === "MULTIPLO";
  const cSplitSum = cSplit.reduce((s, r) => s + toCents(r.amount), 0);
  const cSplitRem = cTotal - cSplitSum;
  const setCSplitRow = (i: number, k: "method" | "amount" | "installments", v: string) => setCSplit((rows) => rows.map((r, idx) => (idx === i ? { ...r, [k]: v } : r)));

  function openCloseModal(r: ReservationRow) {
    setCloseRow(r); setCCoupon(null); setCCouponInput(""); setCDiscount(""); setCMethod("DINHEIRO");
    setCSplit([{ method: "DINHEIRO", amount: "", installments: "1" }, { method: "DEBITO", amount: "", installments: "1" }]);
  }
  async function applyCloseCoupon() {
    const code = cCouponInput.trim();
    if (!code || cSub <= 0) return;
    setCCouponBusy(true);
    const res = await validateSaleCouponAction(code, cSub);
    setCCouponBusy(false);
    if (!res.ok) { setCCoupon(null); return toast(res.error ?? "Cupom inválido.", "error"); }
    setCCoupon({ code: res.code!, type: res.type ?? "", value: res.value ?? 0, minOrder: res.minOrder ?? 0, description: res.description });
    toast(`Cupom ${res.code} aplicado.`, "success");
  }
  async function confirmClose() {
    if (!closeRow) return;
    if (cIsSplit) {
      if (cSplit.filter((r) => toCents(r.amount) > 0).length < 2) return toast("No pagamento dividido, informe ao menos 2 formas.", "error");
      if (cSplitRem !== 0) return toast(`A soma das formas deve ser igual ao total (${formatCents(cTotal)}).`, "error");
    }
    setRowBusy(closeRow.id);
    const res = await closeReservationAction(closeRow.id, {
      couponCode: cCoupon?.code,
      discount: cDiscount || undefined,
      method: cIsSplit ? undefined : cMethod,
      payments: cIsSplit ? cSplit.filter((r) => toCents(r.amount) > 0).map((r) => ({ method: r.method, amount: r.amount, installments: r.method === "CARTAO" ? Number(r.installments) || 1 : undefined })) : undefined,
    });
    setRowBusy(null);
    if (res.ok) { toast(`Venda fechada! Pedido ${res.number}.`, "success"); setCloseRow(null); router.refresh(); }
    else toast(res.error ?? "Erro.", "error");
  }

  async function fechar(id: string, method?: string) {
    setRowBusy(id);
    const res = await closeReservationAction(id, method);
    setRowBusy(null);
    if (res.ok) { toast(`Venda fechada! Pedido ${res.number}.`, "success"); setPayFor(null); router.refresh(); }
    else toast(res.error ?? "Erro.", "error");
  }
  async function registrarPagamento(id: string, method: string) {
    setRowBusy(id);
    const res = await markReservationPaidAction(id, method);
    setRowBusy(null);
    if (res.ok) { toast("Pagamento registrado. Aguardando retirada.", "success"); setPayFor(null); router.refresh(); }
    else toast(res.error ?? "Erro.", "error");
  }
  function openPay(id: string, mode: "fechar" | "pagar") {
    setPayFor({ id, mode }); setPayMethod("DINHEIRO");
  }
  function confirmPay() {
    if (!payFor) return;
    if (payFor.mode === "pagar") registrarPagamento(payFor.id, payMethod);
    else fechar(payFor.id, payMethod);
  }
  async function cancelar(id: string) {
    setRowBusy(id);
    const res = await cancelReservationAction(id);
    setRowBusy(null);
    if (res.ok) { toast("Reserva cancelada. Estoque devolvido.", "success"); router.refresh(); }
    else toast(res.error ?? "Erro.", "error");
  }

  const label = "data-label mb-1.5 block text-muted";

  return (
    <>
      <div className="mb-6 flex justify-end">
        <button onClick={() => setOpen(true)} className="btn btn-primary"><Plus size={16} /> Nova reserva</button>
      </div>

      {reservations.length === 0 ? (
        <EmptyState icon={Bookmark} title="Nenhuma reserva" hint="Reserve uma peça do estoque para um cliente e feche a venda com um clique." />
      ) : (
        <div className="card divide-y divide-line">
          {reservations.map((r) => {
            const active = r.status === "ATIVA";
            return (
              <div key={r.id} className="px-5 py-4">
                <div className="flex flex-wrap items-center gap-4">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="truncate font-semibold">
                        {r.items.length > 1 ? `${r.items.length} produtos` : r.productName}
                      </p>
                      <Badge tone={active ? "warning" : r.status === "FINALIZADA" ? "success" : "neutral"}>
                        {r.status === "ATIVA" ? "Reservada" : r.status === "FINALIZADA" ? "Vendida" : "Cancelada"}
                      </Badge>
                      {active && (
                        <Badge tone={r.paid ? "success" : "neutral"}>
                          {r.paid ? `Pago${r.paidMethod ? ` · ${PAYMENT_METHOD_LABELS[r.paidMethod] ?? r.paidMethod}` : ""} · aguardando retirada` : "Não pago"}
                        </Badge>
                      )}
                    </div>
                    {r.items.length > 1 ? (
                      <ul className="mt-0.5 font-mono text-xs text-muted">
                        {r.items.map((it, idx) => (
                          <li key={idx}>• {it.qty}x {it.productName} ({it.size}/{it.color}) · {formatCents(it.unitPrice * it.qty)}</li>
                        ))}
                        <li className="mt-0.5 text-ink-soft">Total: {formatCents(r.total)}</li>
                      </ul>
                    ) : (
                      <p className="font-mono text-xs text-muted">
                        {r.brand} · {r.size} · {r.color} · {r.qty}x · {formatCents(r.total)}
                      </p>
                    )}
                    <p className="text-xs text-muted">
                      {r.customerName}{r.customerPhone ? ` · ${r.customerPhone}` : ""} · {formatDate(r.createdAt)}
                      {r.orderNumber ? ` · pedido ${r.orderNumber}` : ""}
                    </p>
                    {r.notes && <p className="mt-1 text-xs text-ink-soft"><span className="text-faint">Obs.:</span> {r.notes}</p>}
                  </div>
                  {active && (
                    <div className="flex flex-wrap gap-2">
                      {!r.paid && (
                        <button onClick={() => openPay(r.id, "pagar")} disabled={rowBusy === r.id} className="btn btn-ghost px-3 py-2 text-xs text-positive">
                          Registrar pagamento
                        </button>
                      )}
                      <button onClick={() => (r.paid ? fechar(r.id) : openCloseModal(r))} disabled={rowBusy === r.id} className="btn btn-primary px-3 py-2 text-xs">
                        {rowBusy === r.id ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />} {r.paid ? "Fechar venda (retirada)" : "Fechar venda"}
                      </button>
                      <button onClick={() => cancelar(r.id)} disabled={rowBusy === r.id} className="btn btn-ghost px-3 py-2 text-xs text-negative">
                        <X size={13} /> Cancelar
                      </button>
                    </div>
                  )}
                </div>

                {active && payFor?.id === r.id && (
                  <div className="mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-line bg-void p-3">
                    <span className="text-xs text-muted">
                      {payFor.mode === "pagar" ? "Forma de pagamento (pago agora, retira depois):" : "Fechar venda — forma de pagamento:"}
                    </span>
                    <select className="field w-44 py-2 text-sm" value={payMethod} onChange={(e) => setPayMethod(e.target.value)}>
                      {MANUAL_PAYMENT_METHODS.filter((m) => m !== "A_PRAZO").map((m) => <option key={m} value={m}>{PAYMENT_METHOD_LABELS[m] ?? m}</option>)}
                    </select>
                    <button onClick={confirmPay} disabled={rowBusy === r.id} className="btn btn-primary px-3 py-2 text-xs">
                      {rowBusy === r.id ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />} Confirmar
                    </button>
                    <button onClick={() => setPayFor(null)} className="text-faint hover:text-ink"><X size={15} /></button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      <Modal open={open} onClose={() => setOpen(false)} title="Nova reserva" wide>
        <div className="space-y-4">
          <div>
            <span className={label}>Produtos (pode reservar vários) *</span>
            {/* Itens já no carrinho da reserva */}
            {cart.length > 0 && (
              <div className="mb-2 space-y-1.5">
                {cart.map((x) => (
                  <div key={x.v.id} className="flex items-center gap-2 rounded-[var(--radius)] border border-orange/40 bg-orange/5 px-3 py-2 text-sm">
                    <span className="min-w-0 flex-1 truncate">{x.v.label}</span>
                    <div className="flex items-center rounded border border-line">
                      <button onClick={() => setCartQty(x.v.id, x.qty - 1)} className="px-2 py-1 text-muted hover:text-ink">−</button>
                      <span className="w-8 text-center font-mono text-xs">{x.qty}</span>
                      <button onClick={() => setCartQty(x.v.id, x.qty + 1)} disabled={x.qty >= x.v.stock} className="px-2 py-1 text-muted hover:text-ink disabled:opacity-40">+</button>
                    </div>
                    <span className="w-20 text-right font-mono text-xs text-muted">{formatCents(x.v.price * x.qty)}</span>
                    <button onClick={() => removeFromCart(x.v.id)} className="text-faint hover:text-negative"><X size={14} /></button>
                  </div>
                ))}
                <div className="flex justify-end px-1 text-xs text-muted">Total: <strong className="ml-1 text-ink">{formatCents(cartTotal)}</strong></div>
              </div>
            )}
            <div className="relative">
              <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-faint" />
              <input className="field pl-9" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Buscar produto, tamanho, cor, SKU..." />
            </div>
            {search.trim() && (
              <div className="mt-2 max-h-52 overflow-y-auto rounded-[var(--radius)] border border-line">
                {filtered.map((v) => {
                  const inCart = cart.some((x) => x.v.id === v.id);
                  return (
                    <button
                      key={v.id}
                      onClick={() => addToCart(v)}
                      disabled={v.stock <= 0 || inCart}
                      className={cn(
                        "flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm hover:bg-elevated",
                        (v.stock <= 0 || inCart) && "opacity-40",
                      )}
                    >
                      <span>{v.label}{inCart ? " · já adicionado" : ""}</span>
                      <span className={cn("font-mono text-xs", v.stock <= 3 ? "text-warning" : "text-muted")}>{v.stock} un</span>
                    </button>
                  );
                })}
                {filtered.length === 0 && <p className="p-4 text-center text-sm text-muted">Nada encontrado.</p>}
              </div>
            )}
          </div>

          <div className="grid gap-4">
            <div><span className={label}>Cliente *</span>
              <CustomerAutocomplete
                customers={customers}
                name={customerName}
                onName={setCustomerName}
                onPick={(c) => { setCustomerName(c.name); if (c.phone) setCustomerPhone(c.phone); }}
              />
            </div>
          </div>
          <label className="block"><span className={label}>Telefone (WhatsApp)</span>
            <input className="field" value={customerPhone} onChange={(e) => setCustomerPhone(e.target.value)} placeholder="(11) 99999-9999" />
          </label>
          <label className="block"><span className={label}>Observações</span>
            <textarea className="field min-h-16" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Ex: separar até sexta, cliente confirmou por WhatsApp" />
          </label>

          <div className="flex justify-end gap-3 pt-2">
            <button onClick={() => setOpen(false)} className="btn btn-ghost">Cancelar</button>
            <button onClick={create} disabled={busy} className="btn btn-primary">
              {busy && <Loader2 size={16} className="animate-spin" />} Reservar
            </button>
          </div>
        </div>
      </Modal>

      {/* Fechar venda — PDV completo (cupom, desconto, pagamento dividido) */}
      <Modal open={!!closeRow} onClose={() => setCloseRow(null)} title="Fechar venda da reserva" wide>
        {closeRow && (
          <div className="space-y-4">
            <div className="rounded-[var(--radius)] border border-line p-3 text-sm">
              <p className="font-semibold">{closeRow.customerName}</p>
              <ul className="mt-1 font-mono text-xs text-muted">
                {closeRow.items.map((it, i) => (
                  <li key={i}>• {it.qty}x {it.productName} ({it.size}/{it.color}) · {formatCents(it.unitPrice * it.qty)}</li>
                ))}
              </ul>
            </div>

            {/* Cupom */}
            <div className="rounded-[var(--radius)] border border-line p-3">
              {!cCoupon ? (
                <div className="flex items-center gap-2">
                  <div className="relative flex-1">
                    <Ticket size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-faint" />
                    <input className="field py-2.5 pl-9 uppercase" value={cCouponInput} onChange={(e) => setCCouponInput(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); applyCloseCoupon(); } }} placeholder="Cupom (opcional)" />
                  </div>
                  <button onClick={applyCloseCoupon} disabled={cCouponBusy} className="btn btn-light">{cCouponBusy ? <Loader2 size={16} className="animate-spin" /> : <Ticket size={16} />} Aplicar</button>
                </div>
              ) : (
                <div className="flex items-center justify-between gap-2 text-sm">
                  <span className="inline-flex items-center gap-1 rounded-full border border-positive/40 bg-positive/10 px-2.5 py-1 font-mono text-xs font-semibold text-positive"><Check size={12} /> {cCoupon.code}</span>
                  <button onClick={() => { setCCoupon(null); setCCouponInput(""); }} className="text-faint hover:text-negative"><X size={16} /></button>
                </div>
              )}
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <label><span className={label}>Desconto manual (R$)</span>
                <input className="field" value={cDiscount} onChange={(e) => setCDiscount(e.target.value)} placeholder="0,00" inputMode="decimal" />
              </label>
              <label><span className={label}>Forma de pagamento</span>
                <select className="field" value={cMethod} onChange={(e) => setCMethod(e.target.value)}>
                  {MANUAL_PAYMENT_METHODS.filter((m) => m !== "A_PRAZO").map((m) => <option key={m} value={m}>{PAYMENT_METHOD_LABELS[m] ?? m}</option>)}
                  <option value="MULTIPLO">{PAYMENT_METHOD_LABELS.MULTIPLO}</option>
                </select>
              </label>
            </div>

            {/* Pagamento dividido */}
            {cIsSplit && (
              <div className="rounded-[var(--radius)] border border-line p-3">
                <div className="mb-2 flex items-center justify-between">
                  <span className={label + " !mb-0"}>Formas (dividido)</span>
                  <button type="button" onClick={() => setCSplit((rows) => [...rows, { method: "PIX_MANUAL", amount: "", installments: "1" }])} className="btn btn-ghost px-2.5 py-1.5 text-xs"><Plus size={13} /> Forma</button>
                </div>
                <div className="space-y-2">
                  {cSplit.map((r, i) => (
                    <div key={i} className="flex flex-wrap items-center gap-2">
                      <select className="field w-40 py-2 text-sm" value={r.method} onChange={(e) => setCSplitRow(i, "method", e.target.value)}>
                        {(["DINHEIRO", "PIX_MANUAL", "DEBITO", "CARTAO"] as const).map((m) => <option key={m} value={m}>{PAYMENT_METHOD_LABELS[m]}</option>)}
                      </select>
                      <input className="field w-28 py-2 text-sm" value={r.amount} onChange={(e) => setCSplitRow(i, "amount", e.target.value)} placeholder="0,00" inputMode="decimal" />
                      {r.method === "CARTAO" && (
                        <select className="field w-20 py-2 text-sm" value={r.installments} onChange={(e) => setCSplitRow(i, "installments", e.target.value)} title="Parcelas">
                          {Array.from({ length: 12 }, (_, n) => n + 1).map((n) => <option key={n} value={n}>{n}x</option>)}
                        </select>
                      )}
                      <button type="button" onClick={() => { const rest = cSplitRem + toCents(r.amount); setCSplitRow(i, "amount", (Math.max(0, rest) / 100).toFixed(2).replace(".", ",")); }} className="btn btn-ghost px-2 py-1.5 text-[0.7rem]">restante</button>
                      {cSplit.length > 2 && <button type="button" onClick={() => setCSplit((rows) => rows.filter((_, idx) => idx !== i))} className="text-faint hover:text-negative"><X size={15} /></button>}
                    </div>
                  ))}
                </div>
                <div className="mt-2 text-xs"><span className="text-muted">Soma {formatCents(cSplitSum)} / {formatCents(cTotal)} — </span><span className={cSplitRem === 0 ? "text-positive" : "text-warning"}>{cSplitRem === 0 ? "✓ confere" : cSplitRem > 0 ? `faltam ${formatCents(cSplitRem)}` : `excede ${formatCents(-cSplitRem)}`}</span></div>
              </div>
            )}

            <div className="space-y-1 rounded-[var(--radius)] border border-line p-3 text-sm">
              <div className="flex justify-between text-muted"><span>Subtotal</span><span>{formatCents(cSub)}</span></div>
              {cDiscCents > 0 && <div className="flex justify-between text-positive"><span>Desconto{cCoupon ? ` (cupom ${cCoupon.code})` : ""}</span><span>− {formatCents(cDiscCents)}</span></div>}
              <div className="flex justify-between border-t border-line pt-1 font-semibold"><span>Total</span><span>{formatCents(cTotal)}</span></div>
            </div>

            <div className="flex justify-end gap-3 pt-2">
              <button onClick={() => setCloseRow(null)} className="btn btn-ghost">Cancelar</button>
              <button onClick={confirmClose} disabled={rowBusy === closeRow.id} className="btn btn-primary">
                {rowBusy === closeRow.id ? <Loader2 size={16} className="animate-spin" /> : <Check size={16} />} Fechar venda ({formatCents(cTotal)})
              </button>
            </div>
          </div>
        )}
      </Modal>
    </>
  );
}
