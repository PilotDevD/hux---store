"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Plus, Loader2, Search, X, Minus, Ticket, Check } from "lucide-react";
import { createManualSaleAction, validateSaleCouponAction } from "@/app/actions/backoffice-vendas";
import { Modal } from "./modal";
import { useToast } from "@/components/ui/toast";
import { formatCents } from "@/lib/money";
import { cn } from "@/lib/utils";
import { MANUAL_PAYMENT_METHODS, PAYMENT_METHOD_LABELS } from "@/lib/enums";
import { feeForSale, netAfterFee, type CardMachineOption } from "@/lib/card-machine-fee";

export type VariantOption = { id: string; label: string; stock: number; price: number; search?: string };
export type CustomerOption = { id: string; name: string; phone: string | null; email: string | null };
export type AmbassadorBalance = { id: string; name: string; code: string; email: string | null; balance: number };

export function VendasManager({
  variants, sellers, customers, machines, ambassadors,
}: {
  variants: VariantOption[];
  sellers: { id: string; name: string }[];
  customers: CustomerOption[];
  machines: CardMachineOption[];
  ambassadors: AmbassadorBalance[];
}) {
  const router = useRouter();
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  // Cliente: escolher da base ou cadastrar um novo.
  const [selectedCustomer, setSelectedCustomer] = useState<CustomerOption | null>(null);
  const [custSearch, setCustSearch] = useState("");
  const [newMode, setNewMode] = useState(false);
  const [newName, setNewName] = useState("");
  const [newPhone, setNewPhone] = useState("");
  const [newEmail, setNewEmail] = useState("");
  const [sellerId, setSellerId] = useState(sellers[0]?.id ?? "");
  const [method, setMethod] = useState<string>("DINHEIRO");
  const [installments, setInstallments] = useState("1");
  const [discount, setDiscount] = useState("");
  const [note, setNote] = useState("");
  const [search, setSearch] = useState("");
  const [cart, setCart] = useState<{ v: VariantOption; qty: number }[]>([]);
  // Cupom
  const [couponInput, setCouponInput] = useState("");
  const [coupon, setCoupon] = useState<{ code: string; type: string; value: number; minOrder: number; description?: string } | null>(null);
  const [couponBusy, setCouponBusy] = useState(false);
  // Maquininha + cashback de embaixador
  const [machineId, setMachineId] = useState("");
  const [cashbackUse, setCashbackUse] = useState("");
  const [cashbackAmbId, setCashbackAmbId] = useState(""); // embaixador escolhido p/ resgate
  // Venda a prazo (crediário)
  const [downPayment, setDownPayment] = useState("");
  const [aprazoParcelas, setAprazoParcelas] = useState("2");
  const [firstDueDate, setFirstDueDate] = useState("");
  // Pagamento dividido (item 2)
  const [splitRows, setSplitRows] = useState<{ method: string; amount: string; installments: string }[]>([
    { method: "DINHEIRO", amount: "", installments: "1" },
    { method: "CARTAO", amount: "", installments: "1" },
  ]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return variants.slice(0, 25);
    return variants.filter((v) => (v.search ?? v.label).toLowerCase().includes(q)).slice(0, 25);
  }, [search, variants]);

  const custMatches = useMemo(() => {
    const q = custSearch.trim().toLowerCase();
    if (!q) return [];
    return customers.filter((c) => `${c.name} ${c.phone ?? ""} ${c.email ?? ""}`.toLowerCase().includes(q)).slice(0, 8);
  }, [custSearch, customers]);

  const subtotal = cart.reduce((s, x) => s + x.v.price * x.qty, 0);

  // BR-friendly reais → cents (for the a-prazo preview only; server recomputes).
  const toCents = (s: string) => {
    const n = Number(String(s).trim().replace(/\./g, "").replace(",", "."));
    return isNaN(n) ? 0 : Math.round(n * 100);
  };
  // Coupon discount recomputed live against the current subtotal.
  const couponDiscountCents = useMemo(() => {
    if (!coupon || subtotal <= 0 || subtotal < coupon.minOrder) return 0;
    if (coupon.type === "PERCENT") return Math.round(subtotal * (coupon.value / 100));
    if (coupon.type === "FIXED") return Math.min(coupon.value, subtotal);
    return 0;
  }, [coupon, subtotal]);
  const couponBelowMin = !!coupon && subtotal > 0 && subtotal < coupon.minOrder;

  const manualDiscountCents = toCents(discount);
  const discountTotalCents = Math.min(subtotal, couponDiscountCents + manualDiscountCents);
  const preCashbackTotal = Math.max(0, subtotal - discountTotalCents);

  // Cashback de embaixador: escolha o embaixador na lista (resgata mesmo sem
  // e-mail casado). Se o cliente tiver e-mail de embaixador, já vem selecionado.
  const custEmail = (selectedCustomer?.email ?? newEmail ?? "").trim().toLowerCase();
  const emailMatch = custEmail ? ambassadors.find((a) => (a.email ?? "").toLowerCase() === custEmail) : undefined;
  const selectedAmb = ambassadors.find((a) => a.id === cashbackAmbId) ?? emailMatch ?? null;
  const ambBalance = selectedAmb?.balance ?? 0;
  const cashbackMax = Math.min(ambBalance, preCashbackTotal);
  const cashbackCents = Math.min(cashbackMax, toCents(cashbackUse));

  const totalCents = Math.max(0, preCashbackTotal - cashbackCents);

  // Maquininha: taxa + valor líquido sobre o que o cliente paga.
  const machine = machines.find((m) => m.id === machineId) ?? null;
  const machineFeePct = machine ? feeForSale(machine, method, method === "CARTAO" ? (Number(installments) || 1) : 1) : 0;
  const netReceived = machine ? netAfterFee(totalCents, machineFeePct) : totalCents;

  const entradaCents = Math.min(totalCents, toCents(downPayment));
  const financedCents = Math.max(0, totalCents - entradaCents);
  const nParcelas = Math.max(1, Number(aprazoParcelas) || 1);
  const perParcela = financedCents > 0 ? Math.floor(financedCents / nParcelas) : 0;

  function add(v: VariantOption) { setCart((c) => (c.some((x) => x.v.id === v.id) ? c : [...c, { v, qty: 1 }])); setSearch(""); }
  function setQty(id: string, qty: number) { setCart((c) => c.map((x) => (x.v.id === id ? { ...x, qty: Math.max(1, Math.min(x.v.stock, qty)) } : x))); }
  function resetCustomer() { setSelectedCustomer(null); setCustSearch(""); setNewMode(false); setNewName(""); setNewPhone(""); setNewEmail(""); }
  function reset() { resetCustomer(); setMethod("DINHEIRO"); setInstallments("1"); setDiscount(""); setNote(""); setCart([]); setSearch(""); setDownPayment(""); setAprazoParcelas("2"); setFirstDueDate(""); setCouponInput(""); setCoupon(null); setMachineId(""); setCashbackUse(""); setCashbackAmbId(""); setSplitRows([{ method: "DINHEIRO", amount: "", installments: "1" }, { method: "CARTAO", amount: "", installments: "1" }]); }

  // Pagamento dividido: soma e saldo restante.
  const isSplit = method === "MULTIPLO";
  const splitSumCents = splitRows.reduce((s, r) => s + toCents(r.amount), 0);
  const splitRemainingCents = totalCents - splitSumCents;
  const setSplitRow = (i: number, k: "method" | "amount" | "installments", v: string) =>
    setSplitRows((rows) => rows.map((r, idx) => (idx === i ? { ...r, [k]: v } : r)));
  const addSplitRow = () => setSplitRows((rows) => [...rows, { method: "PIX_MANUAL", amount: "", installments: "1" }]);
  const removeSplitRow = (i: number) => setSplitRows((rows) => rows.length > 2 ? rows.filter((_, idx) => idx !== i) : rows);

  async function applyCoupon() {
    const code = couponInput.trim();
    if (!code) return;
    if (subtotal <= 0) return toast("Adicione itens antes de aplicar o cupom.", "error");
    setCouponBusy(true);
    const res = await validateSaleCouponAction(code, subtotal);
    setCouponBusy(false);
    if (!res.ok) { setCoupon(null); return toast(res.error ?? "Cupom inválido.", "error"); }
    setCoupon({ code: res.code!, type: res.type ?? "", value: res.value ?? 0, minOrder: res.minOrder ?? 0, description: res.description });
    toast(`Cupom ${res.code} aplicado.`, "success");
  }
  function removeCoupon() { setCoupon(null); setCouponInput(""); }

  async function save() {
    if (cart.length === 0) return toast("Adicione ao menos um item.", "error");
    if (!selectedCustomer && (!newMode || newName.trim().length < 2)) return toast("Selecione um cliente da base ou cadastre um novo.", "error");
    if (couponBelowMin) return toast("Subtotal abaixo do mínimo do cupom. Remova o cupom ou ajuste os itens.", "error");
    if (method === "A_PRAZO" && financedCents <= 0) return toast("Na venda a prazo, a entrada deve ser menor que o total.", "error");
    if (isSplit) {
      const filled = splitRows.filter((r) => toCents(r.amount) > 0);
      if (filled.length < 2) return toast("No pagamento dividido, informe ao menos 2 formas com valor.", "error");
      if (splitRemainingCents !== 0) return toast(`A soma das formas deve ser igual ao total (${formatCents(totalCents)}).`, "error");
    }
    setBusy(true);
    const res = await createManualSaleAction({
      customerId: selectedCustomer?.id,
      customerName: selectedCustomer ? undefined : newName,
      customerPhone: selectedCustomer ? undefined : newPhone,
      customerEmail: selectedCustomer ? undefined : newEmail,
      sellerId, paymentMethod: method as never,
      cardInstallments: method === "CARTAO" ? Number(installments) || 1 : undefined,
      payments: isSplit
        ? splitRows.filter((r) => toCents(r.amount) > 0).map((r) => ({ method: r.method as never, amount: r.amount, installments: r.method === "CARTAO" ? Number(r.installments) || 1 : undefined }))
        : undefined,
      downPayment: method === "A_PRAZO" ? downPayment : undefined,
      aprazoParcelas: method === "A_PRAZO" ? nParcelas : undefined,
      firstDueDate: method === "A_PRAZO" && firstDueDate ? firstDueDate : undefined,
      couponCode: coupon?.code,
      cardMachineId: machine && !isSplit ? machine.id : undefined,
      cashbackUse: cashbackCents > 0 ? cashbackUse : undefined,
      cashbackAmbassadorId: cashbackCents > 0 ? selectedAmb?.id : undefined,
      discount, note, items: cart.map((x) => ({ variantId: x.v.id, qty: x.qty })),
    });
    setBusy(false);
    if (res.ok) { toast(`Venda ${res.number} registrada!`, "success"); setOpen(false); reset(); router.refresh(); }
    else toast(res.error ?? "Erro.", "error");
  }

  const label = "data-label mb-1.5 block text-muted";

  return (
    <>
      <div className="flex justify-end">
        <button onClick={() => setOpen(true)} className="btn btn-primary"><Plus size={16} /> Nova venda física</button>
      </div>

      <Modal open={open} onClose={() => setOpen(false)} title="Nova venda física" wide dismissible={false}>
        <div className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <span className={label}>Cliente *</span>
              {selectedCustomer ? (
                <div className="flex items-center justify-between gap-2 rounded-[var(--radius)] border border-positive/40 bg-positive/5 px-3 py-2.5 text-sm">
                  <span className="min-w-0 truncate"><strong>{selectedCustomer.name}</strong>{selectedCustomer.phone ? ` · ${selectedCustomer.phone}` : ""}</span>
                  <button onClick={resetCustomer} className="shrink-0 text-xs text-muted hover:text-negative">trocar</button>
                </div>
              ) : newMode ? (
                <div className="space-y-2 rounded-[var(--radius)] border border-line p-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-ink-soft">Novo cliente (vai para a base de Clientes)</span>
                    <button onClick={() => setNewMode(false)} className="text-xs text-muted hover:text-orange">← escolher da base</button>
                  </div>
                  <input className="field py-2" value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="Nome *" />
                  <div className="grid grid-cols-2 gap-2">
                    <input className="field py-2" value={newPhone} onChange={(e) => setNewPhone(e.target.value)} placeholder="Telefone" inputMode="tel" />
                    <input className="field py-2" value={newEmail} onChange={(e) => setNewEmail(e.target.value)} placeholder="E-mail (opcional)" inputMode="email" />
                  </div>
                </div>
              ) : (
                <div>
                  <div className="relative">
                    <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-faint" />
                    <input className="field pl-9" value={custSearch} onChange={(e) => setCustSearch(e.target.value)} placeholder="Buscar cliente por nome, telefone ou e-mail…" />
                  </div>
                  {custSearch.trim() && (
                    <div className="mt-1 max-h-44 overflow-y-auto rounded-[var(--radius)] border border-line">
                      {custMatches.map((c) => (
                        <button key={c.id} onClick={() => { setSelectedCustomer(c); setCustSearch(""); }} className="flex w-full items-center justify-between px-3 py-2 text-left text-sm hover:bg-elevated">
                          <span className="truncate">{c.name}</span>
                          <span className="ml-2 shrink-0 font-mono text-xs text-muted">{c.phone ?? c.email ?? ""}</span>
                        </button>
                      ))}
                      <button onClick={() => { setNewMode(true); setNewName(custSearch.trim()); setCustSearch(""); }} className="flex w-full items-center gap-2 border-t border-line px-3 py-2 text-left text-sm text-orange hover:bg-elevated">
                        <Plus size={14} /> Cadastrar novo cliente{custSearch.trim() ? `: “${custSearch.trim()}”` : ""}
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
            <label><span className={label}>Vendedor</span>
              <select className="field" value={sellerId} onChange={(e) => setSellerId(e.target.value)}>
                {sellers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </label>
            <label><span className={label}>Forma de pagamento</span>
              <select className="field" value={method} onChange={(e) => setMethod(e.target.value)}>
                {MANUAL_PAYMENT_METHODS.map((m) => <option key={m} value={m}>{PAYMENT_METHOD_LABELS[m]}</option>)}
                <option value="MULTIPLO">{PAYMENT_METHOD_LABELS.MULTIPLO}</option>
                <option value="CREDIARIO">{PAYMENT_METHOD_LABELS.CREDIARIO}</option>
              </select>
            </label>
            {method === "CARTAO" && (
              <label><span className={label}>Parcelas (crédito)</span>
                <select className="field" value={installments} onChange={(e) => setInstallments(e.target.value)}>
                  {Array.from({ length: 12 }, (_, i) => i + 1).map((n) => <option key={n} value={n}>{n}x</option>)}
                </select>
              </label>
            )}
            <label><span className={label}>Desconto (R$)</span><input className="field" value={discount} onChange={(e) => setDiscount(e.target.value)} placeholder="0,00" inputMode="decimal" /></label>
          </div>

          {/* Pagamento dividido (item 2) */}
          {isSplit && (
            <div className="rounded-[var(--radius)] border border-line p-3">
              <div className="mb-2 flex items-center justify-between">
                <span className={label + " !mb-0"}>Formas de pagamento (dividido)</span>
                <button type="button" onClick={addSplitRow} className="btn btn-ghost px-2.5 py-1.5 text-xs"><Plus size={13} /> Forma</button>
              </div>
              <div className="space-y-2">
                {splitRows.map((r, i) => (
                  <div key={i} className="flex flex-wrap items-center gap-2">
                    <select className="field w-40 py-2 text-sm" value={r.method} onChange={(e) => setSplitRow(i, "method", e.target.value)}>
                      {(["DINHEIRO", "PIX_MANUAL", "DEBITO", "CARTAO"] as const).map((m) => <option key={m} value={m}>{PAYMENT_METHOD_LABELS[m]}</option>)}
                    </select>
                    <input className="field w-28 py-2 text-sm" value={r.amount} onChange={(e) => setSplitRow(i, "amount", e.target.value)} placeholder="0,00" inputMode="decimal" />
                    {r.method === "CARTAO" && (
                      <select className="field w-20 py-2 text-sm" value={r.installments} onChange={(e) => setSplitRow(i, "installments", e.target.value)} title="Parcelas">
                        {Array.from({ length: 12 }, (_, n) => n + 1).map((n) => <option key={n} value={n}>{n}x</option>)}
                      </select>
                    )}
                    <button type="button" onClick={() => { const rest = splitRemainingCents + toCents(r.amount); setSplitRow(i, "amount", (Math.max(0, rest) / 100).toFixed(2).replace(".", ",")); }} className="btn btn-ghost px-2 py-1.5 text-[0.7rem]" title="Preencher com o restante">restante</button>
                    {splitRows.length > 2 && (
                      <button type="button" onClick={() => removeSplitRow(i)} className="text-faint hover:text-negative"><X size={15} /></button>
                    )}
                  </div>
                ))}
              </div>
              <div className="mt-2 flex items-center justify-between text-xs">
                <span className="text-muted">Soma: <strong className={cn(splitRemainingCents === 0 ? "text-positive" : "text-ink")}>{formatCents(splitSumCents)}</strong> / {formatCents(totalCents)}</span>
                <span className={cn("font-semibold", splitRemainingCents === 0 ? "text-positive" : splitRemainingCents > 0 ? "text-warning" : "text-negative")}>
                  {splitRemainingCents === 0 ? "✓ confere" : splitRemainingCents > 0 ? `faltam ${formatCents(splitRemainingCents)}` : `excede ${formatCents(-splitRemainingCents)}`}
                </span>
              </div>
            </div>
          )}

          {/* Cupom de desconto */}
          <div className="rounded-[var(--radius)] border border-line p-3">
            {!coupon ? (
              <div className="flex items-center gap-2">
                <div className="relative flex-1">
                  <Ticket size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-faint" />
                  <input
                    className="field py-2.5 pl-9 uppercase"
                    value={couponInput}
                    onChange={(e) => setCouponInput(e.target.value)}
                    onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); applyCoupon(); } }}
                    placeholder="Cupom de desconto (opcional)"
                  />
                </div>
                <button onClick={applyCoupon} disabled={couponBusy} className="btn btn-light">
                  {couponBusy ? <Loader2 size={16} className="animate-spin" /> : <Ticket size={16} />} Aplicar
                </button>
              </div>
            ) : (
              <div className="flex items-center justify-between gap-2">
                <span className="flex min-w-0 items-center gap-2 text-sm">
                  <span className="inline-flex items-center gap-1 rounded-full border border-positive/40 bg-positive/10 px-2.5 py-1 font-mono text-xs font-semibold text-positive"><Check size={12} /> {coupon.code}</span>
                  <span className="truncate text-muted">{coupon.description ?? (coupon.type === "PERCENT" ? `${coupon.value}% de desconto` : coupon.type === "FIXED" ? `${formatCents(coupon.value)} de desconto` : "")}</span>
                </span>
                <button onClick={removeCoupon} className="text-faint hover:text-negative" title="Remover cupom"><X size={16} /></button>
              </div>
            )}
            {couponBelowMin && coupon && <p className="mt-2 text-xs text-negative">Este cupom exige subtotal mínimo de {formatCents(coupon.minOrder)}.</p>}
          </div>

          {(method === "CARTAO" || method === "DEBITO") && machines.length > 0 && (
            <div className="grid gap-3 rounded-[var(--radius)] border border-line p-3 sm:grid-cols-2">
              <label><span className={label}>Maquininha</span>
                <select className="field" value={machineId} onChange={(e) => setMachineId(e.target.value)}>
                  <option value="">— Não informar —</option>
                  {machines.map((m) => <option key={m.id} value={m.id}>{m.name}{m.provider ? ` (${m.provider})` : ""}</option>)}
                </select>
              </label>
              {machine && (
                <div className="flex flex-col justify-end text-sm">
                  <span className="text-muted">Taxa {machineFeePct}%{method === "CARTAO" && Number(installments) > 1 ? ` · ${installments}x` : ""}</span>
                  <span>Você recebe líquido: <strong className="text-positive">{formatCents(netReceived)}</strong></span>
                </div>
              )}
            </div>
          )}

          {ambassadors.length > 0 && (
            <div className="rounded-[var(--radius)] border border-brand/40 bg-brand/5 p-3">
              <div className="flex items-center justify-between">
                <span className={label + " !mb-0"}>Cashback de embaixador</span>
                {selectedAmb && <span className="text-xs text-muted">saldo {formatCents(ambBalance)}</span>}
              </div>
              <select
                className="field mt-2 py-2"
                value={selectedAmb?.id ?? ""}
                onChange={(e) => { setCashbackAmbId(e.target.value); setCashbackUse(""); }}
              >
                <option value="">— Nenhum (sem resgate) —</option>
                {ambassadors.map((a) => (
                  <option key={a.id} value={a.id}>{a.name} · {a.code} · saldo {formatCents(a.balance)}</option>
                ))}
              </select>
              {selectedAmb && (
                <>
                  <div className="mt-2 flex items-center gap-2">
                    <input className="field py-2" value={cashbackUse} onChange={(e) => setCashbackUse(e.target.value)} placeholder="0,00" inputMode="decimal" />
                    <button type="button" onClick={() => setCashbackUse((cashbackMax / 100).toFixed(2).replace(".", ","))} className="btn btn-ghost px-3 py-2 text-xs">Usar máx.</button>
                  </div>
                  {cashbackCents > 0
                    ? <p className="mt-1 text-xs text-brand">− {formatCents(cashbackCents)} de cashback aplicado.</p>
                    : <p className="mt-1 text-xs text-muted">Resgate até {formatCents(cashbackMax)} desta venda.</p>}
                </>
              )}
            </div>
          )}

          {method === "A_PRAZO" && (
            <div className="grid gap-4 rounded-[var(--radius)] border border-orange/30 bg-orange/5 p-4 sm:grid-cols-3">
              <label><span className={label}>Entrada (R$)</span>
                <input className="field" value={downPayment} onChange={(e) => setDownPayment(e.target.value)} placeholder="0,00" inputMode="decimal" />
              </label>
              <label><span className={label}>Parcelas</span>
                <select className="field" value={aprazoParcelas} onChange={(e) => setAprazoParcelas(e.target.value)}>
                  {Array.from({ length: 24 }, (_, i) => i + 1).map((n) => <option key={n} value={n}>{n}x</option>)}
                </select>
              </label>
              <label><span className={label}>1º vencimento</span>
                <input type="date" className="field" value={firstDueDate} onChange={(e) => setFirstDueDate(e.target.value)} />
              </label>
              <p className="sm:col-span-3 text-xs text-ink-soft">
                {financedCents > 0
                  ? <>Financiado <strong>{formatCents(financedCents)}</strong> em <strong>{nParcelas}x</strong> de aprox. <strong>{formatCents(perParcela)}</strong>{entradaCents > 0 ? <> · entrada {formatCents(entradaCents)}</> : null}. Se o vencimento ficar em branco, começa no próximo mês.</>
                  : <span className="text-negative">A entrada precisa ser menor que o total ({formatCents(totalCents)}).</span>}
              </p>
            </div>
          )}

          {method === "CREDIARIO" && (
            <div className="rounded-[var(--radius)] border border-orange/30 bg-orange/5 p-4 text-xs text-ink-soft">
              Venda lançada no <strong>crediário do cliente</strong> (conta aberta). O produto sai do estoque agora e o valor entra como saldo devedor — o cliente paga quando quiser, pela aba <strong>Crediário</strong>. Exige um cliente identificado.
            </div>
          )}

          <div>
            <span className={label}>Itens *</span>
            <div className="relative">
              <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-faint" />
              <input className="field pl-9" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Buscar por produto, SKU, código do fornecedor, cor..." />
            </div>
            {search && (
              <div className="mt-2 max-h-44 overflow-y-auto rounded-[var(--radius)] border border-line">
                {filtered.map((v) => (
                  <button key={v.id} onClick={() => add(v)} disabled={v.stock <= 0} className={cn("flex w-full items-center justify-between px-3 py-2 text-left text-sm hover:bg-elevated", v.stock <= 0 && "opacity-40")}>
                    <span>{v.label}</span><span className="font-mono text-xs text-muted">{v.stock}un · {formatCents(v.price)}</span>
                  </button>
                ))}
                {filtered.length === 0 && <p className="p-3 text-center text-sm text-muted">Nada encontrado.</p>}
              </div>
            )}
          </div>

          {cart.length > 0 && (
            <div className="space-y-2 rounded-[var(--radius)] border border-line p-3">
              {cart.map((x) => (
                <div key={x.v.id} className="flex items-center justify-between gap-3 text-sm">
                  <span className="min-w-0 flex-1 truncate">{x.v.label}</span>
                  <span className="text-muted">{formatCents(x.v.price * x.qty)}</span>
                  <div className="flex items-center rounded-[var(--radius)] border border-line">
                    <button onClick={() => setQty(x.v.id, x.qty - 1)} className="grid size-7 place-items-center text-muted hover:text-ink"><Minus size={13} /></button>
                    <span className="w-7 text-center font-mono text-xs">{x.qty}</span>
                    <button onClick={() => setQty(x.v.id, x.qty + 1)} className="grid size-7 place-items-center text-muted hover:text-ink"><Plus size={13} /></button>
                  </div>
                  <button onClick={() => setCart((c) => c.filter((y) => y.v.id !== x.v.id))} className="text-faint hover:text-negative"><X size={15} /></button>
                </div>
              ))}
              <div className="space-y-1 border-t border-line pt-2 text-sm">
                <div className="flex justify-between text-muted"><span>Subtotal</span><span>{formatCents(subtotal)}</span></div>
                {couponDiscountCents > 0 && (
                  <div className="flex justify-between text-positive"><span>Cupom {coupon?.code}</span><span>− {formatCents(couponDiscountCents)}</span></div>
                )}
                {manualDiscountCents > 0 && (
                  <div className="flex justify-between text-muted"><span>Desconto manual</span><span>− {formatCents(manualDiscountCents)}</span></div>
                )}
                {cashbackCents > 0 && (
                  <div className="flex justify-between text-brand"><span>Cashback embaixador</span><span>− {formatCents(cashbackCents)}</span></div>
                )}
                <div className="flex justify-between border-t border-line pt-1 font-semibold"><span>Total</span><span>{formatCents(totalCents)}</span></div>
                {machine && (
                  <div className="flex justify-between text-xs text-muted"><span>Líquido na maquininha ({machineFeePct}%)</span><span className="text-positive">{formatCents(netReceived)}</span></div>
                )}
              </div>
            </div>
          )}
          <label className="block"><span className={label}>Observação</span><input className="field" value={note} onChange={(e) => setNote(e.target.value)} /></label>

          <div className="flex justify-end gap-3 pt-2">
            <button onClick={() => setOpen(false)} className="btn btn-ghost">Cancelar</button>
            <button onClick={save} disabled={busy} className="btn btn-primary">{busy && <Loader2 size={16} className="animate-spin" />} Registrar venda</button>
          </div>
        </div>
      </Modal>
    </>
  );
}
