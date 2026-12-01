import { useState, useMemo } from "react";
import { useNavigate } from "react-router-dom";
import { motion } from "framer-motion";
import { BottomNav } from "@/components/ui/BottomNav";
import { ProPageHeader } from "@/components/ui/ProPageHeader";
import { ChevronLeft, ChevronRight, MapPin, Clock, Loader2, CalendarCheck, Sparkles, Check } from "lucide-react";
import { cn } from "@/lib/utils";
import { parseLocalDate } from "@/lib/utils";
import { useFlatProOrders } from "@/hooks/useOrders";
import { useAvailableOrdersForPro, useAcceptOrder } from "@/hooks/useProData";
import { ganhoDiarista } from "@/lib/ganhoDiarista";
import { useProOrdersRealtime } from "@/hooks/useOrderRealtime";
import { useAuth } from "@/contexts/AuthContext";

const container = { hidden: { opacity: 0 }, show: { opacity: 1, transition: { staggerChildren: 0.05 } } };
const item = { hidden: { opacity: 0, y: 12 }, show: { opacity: 1, y: 0 } };

const MEUS = ["confirmed", "en_route", "in_progress"];
const FEITOS = ["completed", "rated", "paid_out"];
const DIAS = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"];

const chave = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const reais = (v: number) => `R$ ${v.toFixed(2).replace(".", ",")}`;

const STATUS: Record<string, { label: string; cor: string }> = {
  confirmed: { label: "Confirmado", cor: "bg-primary/10 text-primary" },
  en_route: { label: "A caminho", cor: "bg-warning/10 text-warning" },
  in_progress: { label: "Em andamento", cor: "bg-success/10 text-success" },
  completed: { label: "Concluído", cor: "bg-muted text-muted-foreground" },
  rated: { label: "Concluído", cor: "bg-muted text-muted-foreground" },
  paid_out: { label: "Concluído", cor: "bg-muted text-muted-foreground" },
};

export default function ProAgenda() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const hoje = useMemo(() => new Date(), []);
  const [mes, setMes] = useState(new Date(hoje.getFullYear(), hoje.getMonth(), 1));
  const [dia, setDia] = useState(chave(hoje));

  const { orders, isLoading } = useFlatProOrders();
  const { data: disponiveis = [] } = useAvailableOrdersForPro();
  const aceitar = useAcceptOrder();
  const [aceitando, setAceitando] = useState<string | null>(null);

  useProOrdersRealtime(user?.id || null);

  // Meus serviços (a fazer e já feitos) agrupados por dia
  const meusPorDia = useMemo(() => {
    const mapa = new Map<string, typeof orders>();
    for (const o of orders) {
      if (![...MEUS, ...FEITOS].includes(o.status || "")) continue;
      const k = chave(parseLocalDate(o.scheduled_date));
      mapa.set(k, [...(mapa.get(k) || []), o]);
    }
    for (const lista of mapa.values()) lista.sort((a, b) => a.scheduled_time.localeCompare(b.scheduled_time));
    return mapa;
  }, [orders]);

  // Pedidos do mural (ainda sem diarista) agrupados por dia
  const livresPorDia = useMemo(() => {
    const mapa = new Map<string, typeof disponiveis>();
    for (const o of disponiveis) mapa.set(o.scheduledDate, [...(mapa.get(o.scheduledDate) || []), o]);
    return mapa;
  }, [disponiveis]);

  const aFazer = useMemo(
    () =>
      orders
        .filter((o) => MEUS.includes(o.status || "") && chave(parseLocalDate(o.scheduled_date)) >= chave(hoje))
        .sort((a, b) => (a.scheduled_date + a.scheduled_time).localeCompare(b.scheduled_date + b.scheduled_time)),
    [orders, hoje],
  );

  // Resumo dos próximos 7 dias
  const semana = useMemo(() => {
    const fim = new Date(hoje);
    fim.setDate(fim.getDate() + 6);
    const lista = aFazer.filter((o) => chave(parseLocalDate(o.scheduled_date)) <= chave(fim));
    return { qtd: lista.length, ganho: lista.reduce((s, o) => s + ganhoDiarista(o), 0) };
  }, [aFazer, hoje]);

  const diasNoMes = new Date(mes.getFullYear(), mes.getMonth() + 1, 0).getDate();
  const primeiroDia = mes.getDay();
  const nomeDoMes = mes.toLocaleDateString("pt-BR", { month: "long", year: "numeric" });
  const hojeK = chave(hoje);

  const diaSelecionado = parseLocalDate(dia);
  const meusDoDia = meusPorDia.get(dia) || [];
  const livresDoDia = livresPorDia.get(dia) || [];
  const tituloDoDia =
    dia === hojeK
      ? "Hoje"
      : diaSelecionado.toLocaleDateString("pt-BR", { weekday: "long", day: "numeric", month: "long" });

  const irParaHoje = () => {
    setMes(new Date(hoje.getFullYear(), hoje.getMonth(), 1));
    setDia(hojeK);
  };

  const handleAceitar = async (id: string) => {
    setAceitando(id);
    try {
      await aceitar.mutateAsync(id);
    } catch {
      /* o aviso já apareceu */
    } finally {
      setAceitando(null);
    }
  };

  if (isLoading) {
    return (
      <div className="fixed inset-0 bg-background flex items-center justify-center">
        <Loader2 className="w-8 h-8 animate-spin text-primary" />
      </div>
    );
  }

  return (
    <div className="h-full bg-background flex flex-col safe-top">
      <ProPageHeader
        title="Minha agenda"
        subtitle={
          aFazer.length === 0
            ? "Nenhum serviço marcado"
            : `${aFazer.length} ${aFazer.length === 1 ? "serviço marcado" : "serviços marcados"}`
        }
        rightAction={
          dia !== hojeK || mes.getMonth() !== hoje.getMonth() || mes.getFullYear() !== hoje.getFullYear() ? (
            <button
              onClick={irParaHoje}
              className="text-[12px] font-semibold text-primary px-3 py-1.5 rounded-full bg-primary/10 hover:bg-primary/15 transition-colors"
            >
              Hoje
            </button>
          ) : undefined
        }
      />

      <main className="flex-1 overflow-y-auto min-h-0">
        <motion.div variants={container} initial="hidden" animate="show" className="px-5 pb-6 space-y-4">
          {/* Resumo da semana */}
          <motion.div variants={item} className="grid grid-cols-2 gap-3">
            <div className="rounded-2xl border border-border/60 bg-card p-4 shadow-sm">
              <p className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">Próximos 7 dias</p>
              <p className="text-[22px] font-bold text-foreground leading-tight mt-1">
                {semana.qtd} <span className="text-[13px] font-medium text-muted-foreground">{semana.qtd === 1 ? "serviço" : "serviços"}</span>
              </p>
            </div>
            <div className="rounded-2xl border border-success/25 bg-success/5 p-4">
              <p className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">Você recebe</p>
              <p className="text-[22px] font-bold text-success leading-tight mt-1">{reais(semana.ganho)}</p>
            </div>
          </motion.div>

          {/* Calendário */}
          <motion.div variants={item} className="bg-card rounded-3xl border border-border/60 p-4 shadow-sm">
            <div className="flex items-center justify-between mb-3">
              <button
                onClick={() => setMes(new Date(mes.getFullYear(), mes.getMonth() - 1, 1))}
                className="w-10 h-10 rounded-xl bg-muted/60 hover:bg-muted flex items-center justify-center transition-colors"
                aria-label="Mês anterior"
              >
                <ChevronLeft className="w-5 h-5 text-foreground" />
              </button>
              <h2 className="font-semibold text-foreground first-letter:uppercase">{nomeDoMes}</h2>
              <button
                onClick={() => setMes(new Date(mes.getFullYear(), mes.getMonth() + 1, 1))}
                className="w-10 h-10 rounded-xl bg-muted/60 hover:bg-muted flex items-center justify-center transition-colors"
                aria-label="Próximo mês"
              >
                <ChevronRight className="w-5 h-5 text-foreground" />
              </button>
            </div>

            <div className="grid grid-cols-7 gap-1 mb-1">
              {DIAS.map((d) => (
                <div key={d} className="text-center text-[10px] font-semibold text-muted-foreground py-1.5 uppercase tracking-wider">
                  {d}
                </div>
              ))}
            </div>

            <div className="grid grid-cols-7 gap-1">
              {Array.from({ length: primeiroDia }).map((_, i) => (
                <div key={`v-${i}`} />
              ))}
              {Array.from({ length: diasNoMes }).map((_, i) => {
                const n = i + 1;
                const k = chave(new Date(mes.getFullYear(), mes.getMonth(), n));
                const meus = (meusPorDia.get(k) || []).filter((o) => MEUS.includes(o.status || "")).length;
                const feitos = (meusPorDia.get(k) || []).length - meus;
                const livres = (livresPorDia.get(k) || []).length;
                const selecionado = k === dia;
                const ehHoje = k === hojeK;
                const passado = k < hojeK;

                return (
                  <button
                    key={k}
                    onClick={() => setDia(k)}
                    aria-label={`Dia ${n}${meus ? `, ${meus} serviço(s) seu(s)` : ""}${livres ? `, ${livres} pedido(s) disponível(is)` : ""}`}
                    className={cn(
                      "relative aspect-square rounded-2xl flex flex-col items-center justify-center text-[14px] transition-all",
                      selecionado
                        ? "bg-primary text-primary-foreground font-semibold shadow-sm scale-[1.04]"
                        : meus > 0
                        ? "bg-primary/10 text-primary font-semibold"
                        : livres > 0
                        ? "border border-dashed border-warning/60 text-foreground font-medium"
                        : ehHoje
                        ? "bg-accent text-accent-foreground font-semibold"
                        : passado
                        ? "text-muted-foreground/60"
                        : "text-foreground hover:bg-muted/60",
                    )}
                  >
                    {n}
                    <span className="absolute bottom-1.5 flex gap-0.5">
                      {meus > 0 && <span className={cn("w-1.5 h-1.5 rounded-full", selecionado ? "bg-primary-foreground" : "bg-primary")} />}
                      {livres > 0 && <span className={cn("w-1.5 h-1.5 rounded-full", selecionado ? "bg-primary-foreground/70" : "bg-warning")} />}
                      {meus === 0 && feitos > 0 && <span className={cn("w-1.5 h-1.5 rounded-full", selecionado ? "bg-primary-foreground/60" : "bg-muted-foreground/40")} />}
                    </span>
                    {ehHoje && !selecionado && <span className="absolute top-1 right-1.5 w-1.5 h-1.5 rounded-full bg-success" />}
                  </button>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 mt-4 pt-3 border-t border-border/60 text-[11px] text-muted-foreground">
              <span className="inline-flex items-center gap-1.5"><span className="w-2 h-2 rounded-full bg-primary" /> Seu serviço</span>
              <span className="inline-flex items-center gap-1.5"><span className="w-2 h-2 rounded-full bg-warning" /> Pedido disponível</span>
              <span className="inline-flex items-center gap-1.5"><span className="w-2 h-2 rounded-full bg-muted-foreground/40" /> Concluído</span>
            </div>
          </motion.div>

          {/* Dia escolhido */}
          <motion.section variants={item} className="space-y-2.5">
            <h3 className="text-sm font-bold text-foreground first-letter:uppercase">{tituloDoDia}</h3>

            {meusDoDia.length === 0 && livresDoDia.length === 0 && (
              <div className="text-center py-8 px-4 bg-card rounded-2xl border border-border/60 shadow-sm">
                <div className="w-11 h-11 rounded-2xl bg-muted flex items-center justify-center mx-auto mb-2.5">
                  <CalendarCheck className="w-5 h-5 text-muted-foreground" />
                </div>
                <p className="text-sm font-medium text-foreground">Dia livre</p>
                <p className="text-xs text-muted-foreground mt-1">
                  Quando chegar um pedido para este dia, ele aparece aqui.
                </p>
              </div>
            )}

            {meusDoDia.map((order) => {
              const st = STATUS[order.status || ""] || STATUS.confirmed;
              const cliente = (order as { client_profile?: { full_name?: string | null } | null }).client_profile?.full_name;
              return (
                <motion.button
                  key={order.id}
                  whileTap={{ scale: 0.98 }}
                  onClick={() => navigate(`/pro/order/${order.id}`)}
                  className="w-full flex items-stretch gap-3 p-4 bg-card rounded-2xl border border-border/60 shadow-sm hover:border-primary/30 transition-all text-left"
                >
                  <div className="w-14 shrink-0 rounded-xl bg-primary/10 flex flex-col items-center justify-center">
                    <Clock className="w-3.5 h-3.5 text-primary mb-0.5" />
                    <span className="text-[13px] font-bold text-primary leading-none">{order.scheduled_time.slice(0, 5)}</span>
                  </div>
                  <div className="flex-1 min-w-0">
                    <span className={cn("inline-block px-1.5 py-0.5 rounded-full text-[10px] font-semibold mb-1", st.cor)}>{st.label}</span>
                    <h4 className="text-sm font-semibold text-foreground truncate">{order.service?.name || "Serviço"}</h4>
                    <p className="flex items-center gap-1 text-xs text-muted-foreground mt-1 truncate">
                      <MapPin className="w-3.5 h-3.5 shrink-0" />
                      {order.address?.neighborhood}, {order.address?.city}
                    </p>
                    {cliente && <p className="text-xs text-muted-foreground mt-0.5 truncate">Cliente: <span className="text-foreground font-medium">{cliente}</span></p>}
                  </div>
                  <span className="text-sm font-bold text-success shrink-0 self-center">{reais(ganhoDiarista(order))}</span>
                </motion.button>
              );
            })}

            {livresDoDia.map((o) => (
              <div key={o.id} className="p-4 rounded-2xl border border-dashed border-warning/60 bg-warning/5">
                <div className="flex items-center gap-3">
                  <div className="w-14 h-14 shrink-0 rounded-xl bg-warning/15 flex flex-col items-center justify-center">
                    <Sparkles className="w-3.5 h-3.5 text-warning mb-0.5" />
                    <span className="text-[13px] font-bold text-foreground leading-none">{o.time}</span>
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-[10px] font-semibold text-warning uppercase tracking-wider">Pedido disponível</p>
                    <h4 className="text-sm font-semibold text-foreground truncate">{o.serviceName}</h4>
                    <p className="flex items-center gap-1 text-xs text-muted-foreground mt-0.5 truncate">
                      <MapPin className="w-3.5 h-3.5 shrink-0" />
                      {o.neighborhood}, {o.city}
                    </p>
                  </div>
                  <span className="text-sm font-bold text-success shrink-0">{reais(o.proEarning)}</span>
                </div>
                <button
                  onClick={() => handleAceitar(o.id)}
                  disabled={aceitando === o.id}
                  className="mt-3 w-full h-11 rounded-xl bg-primary text-primary-foreground text-[14px] font-semibold flex items-center justify-center gap-2 hover:opacity-90 transition-opacity disabled:opacity-60"
                >
                  {aceitando === o.id ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" strokeWidth={2.5} />}
                  Aceitar este pedido
                </button>
              </div>
            ))}
          </motion.section>

          {/* Próximos serviços */}
          {aFazer.length > 0 && (
            <motion.section variants={item} className="space-y-2">
              <h3 className="text-sm font-bold text-foreground">Seus próximos serviços</h3>
              <div className="bg-card rounded-2xl border border-border/60 shadow-sm divide-y divide-border/60">
                {aFazer.slice(0, 6).map((order) => {
                  const d = parseLocalDate(order.scheduled_date);
                  return (
                    <button
                      key={order.id}
                      onClick={() => {
                        setMes(new Date(d.getFullYear(), d.getMonth(), 1));
                        setDia(chave(d));
                      }}
                      className="w-full flex items-center gap-3 px-4 py-3 text-left hover:bg-accent/40 transition-colors first:rounded-t-2xl last:rounded-b-2xl"
                    >
                      <div className="w-11 shrink-0 text-center">
                        <p className="text-[10px] font-semibold text-muted-foreground uppercase">{DIAS[d.getDay()]}</p>
                        <p className="text-[18px] font-bold text-foreground leading-none">{d.getDate()}</p>
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-semibold text-foreground truncate">{order.service?.name || "Serviço"}</p>
                        <p className="text-xs text-muted-foreground truncate">
                          {order.scheduled_time.slice(0, 5)} · {order.address?.neighborhood}
                        </p>
                      </div>
                      <span className="text-sm font-bold text-success shrink-0">{reais(ganhoDiarista(order))}</span>
                    </button>
                  );
                })}
              </div>
            </motion.section>
          )}
        </motion.div>
      </main>

      <BottomNav variant="pro" />
    </div>
  );
}
