import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { parseLocalDate, cn } from "@/lib/utils";
import { toast } from "sonner";
import { Check, Clock, Loader2, MapPin, UserCheck, UserPlus, X } from "lucide-react";

/**
 * Acompanhamento ao vivo para a administração: cada pedido pago aparece com a
 * etapa em que está, quem aceitou e, se ainda não tem diarista, quanto falta
 * para o reembolso automático. Daqui também dá para escolher a diarista à mão
 * (quando a combinação foi feita por fora do app).
 */

const ETAPAS = [
  { chave: "pago", rotulo: "Pago" },
  { chave: "aceito", rotulo: "Diarista aceitou" },
  { chave: "a_caminho", rotulo: "A caminho" },
  { chave: "fazendo", rotulo: "Em andamento" },
  { chave: "feito", rotulo: "Concluído" },
] as const;

const POSICAO: Record<string, number> = {
  scheduled: 0,
  matching: 0,
  confirmed: 1,
  en_route: 2,
  in_progress: 3,
  completed: 4,
};

type Pedido = {
  id: string;
  status: string;
  scheduled_date: string;
  scheduled_time: string;
  total_price: number;
  client_id: string;
  pro_id: string | null;
  services: { name: string } | null;
  addresses: { neighborhood: string | null; city: string | null } | null;
};

type Diarista = {
  user_id: string;
  nome: string;
  status: string | null;
  last_seen_at: string | null;
  emOperacao: boolean;
};

function quando(p: Pedido) {
  const d = parseLocalDate(p.scheduled_date);
  const hoje = new Date();
  const amanha = new Date();
  amanha.setDate(hoje.getDate() + 1);
  const dia =
    d.toDateString() === hoje.toDateString()
      ? "Hoje"
      : d.toDateString() === amanha.toDateString()
      ? "Amanhã"
      : d.toLocaleDateString("pt-BR", { weekday: "short", day: "2-digit", month: "2-digit" });
  return `${dia} às ${p.scheduled_time.slice(0, 5)}`;
}

function falta(ate: Date, agora: number) {
  const min = Math.round((ate.getTime() - agora) / 60000);
  if (min <= 0) return "a qualquer momento";
  if (min < 60) return `em ${min} min`;
  const h = Math.floor(min / 60);
  return `em ${h}h${String(min % 60).padStart(2, "0")}`;
}

export function AcompanharPedidos() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [agora, setAgora] = useState(Date.now());
  const [escolhendo, setEscolhendo] = useState<Pedido | null>(null);

  useEffect(() => {
    const t = setInterval(() => setAgora(Date.now()), 30000);
    return () => clearInterval(t);
  }, []);

  const { data, isLoading } = useQuery({
    queryKey: ["admin_acompanhar"],
    refetchInterval: 30000,
    queryFn: async () => {
      const { data: pedidos } = await supabase
        .from("orders")
        .select(
          "id, status, scheduled_date, scheduled_time, total_price, client_id, pro_id, services(name), addresses(neighborhood, city)",
        )
        .in("status", ["scheduled", "matching", "confirmed", "en_route", "in_progress", "completed"])
        .order("scheduled_date", { ascending: true })
        .order("scheduled_time", { ascending: true })
        .limit(40);
      const lista = (pedidos || []) as unknown as Pedido[];
      const ids = [...new Set(lista.flatMap((p) => [p.client_id, p.pro_id]).filter(Boolean))] as string[];
      const [{ data: pessoas }, { data: pagos }] = await Promise.all([
        ids.length
          ? supabase.from("profiles").select("user_id, full_name, conta_de_teste" as never).in("user_id", ids)
          : Promise.resolve({ data: [] as never[] }),
        lista.length
          ? supabase
              .from("payments")
              .select("order_id, updated_at, status")
              .in("order_id", lista.map((p) => p.id))
              .eq("status", "confirmed")
          : Promise.resolve({ data: [] as never[] }),
      ]);
      const nomes = new Map<string, { nome: string; teste: boolean }>();
      ((pessoas || []) as unknown as { user_id: string; full_name: string | null; conta_de_teste: boolean }[]).forEach(
        (x) => nomes.set(x.user_id, { nome: x.full_name || "Sem nome", teste: !!x.conta_de_teste }),
      );
      const pagoEm = new Map<string, string>();
      ((pagos || []) as { order_id: string; updated_at: string }[]).forEach((x) => pagoEm.set(x.order_id, x.updated_at));
      // concluído só fica aqui por 7 dias (depois disso é histórico, na aba "Todos os pedidos")
      const seteDiasAtras = new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString().slice(0, 10);
      return {
        lista: lista.filter(
          (p) => !nomes.get(p.client_id)?.teste && (p.status !== "completed" || p.scheduled_date >= seteDiasAtras),
        ),
        nomes,
        pagoEm,
      };
    },
  });

  const { data: diaristas = [] } = useQuery({
    queryKey: ["admin_diaristas_para_escolher"],
    enabled: !!escolhendo,
    queryFn: async (): Promise<Diarista[]> => {
      const { data: pros } = await supabase
        .from("pro_profiles")
        .select("user_id, status, verified, last_seen_at" as never)
        .eq("verified", true);
      const lista = (pros || []) as unknown as { user_id: string; status: string | null; last_seen_at: string | null }[];
      if (!lista.length) return [];
      const { data: pessoas } = await supabase
        .from("profiles")
        .select("user_id, full_name, conta_de_teste" as never)
        .in("user_id", lista.map((x) => x.user_id));
      const mapa = new Map(
        ((pessoas || []) as unknown as { user_id: string; full_name: string | null; conta_de_teste: boolean }[]).map((x) => [x.user_id, x]),
      );
      const limite = Date.now() - 30 * 24 * 3600 * 1000;
      return lista
        .filter((x) => !mapa.get(x.user_id)?.conta_de_teste && !["suspended", "rejected"].includes(x.status || ""))
        .map((x) => ({
          user_id: x.user_id,
          nome: mapa.get(x.user_id)?.full_name || "Sem nome",
          status: x.status,
          last_seen_at: x.last_seen_at,
          emOperacao: x.status === "active" && !!x.last_seen_at && new Date(x.last_seen_at).getTime() > limite,
        }))
        .sort((a, b) => Number(b.emOperacao) - Number(a.emOperacao) || a.nome.localeCompare(b.nome));
    },
  });

  const atribuir = useMutation({
    mutationFn: async ({ pedido, diarista }: { pedido: Pedido; diarista: Diarista }) => {
      const { data: ok, error } = await supabase
        .from("orders")
        .update({ pro_id: diarista.user_id, status: "confirmed", updated_at: new Date().toISOString() })
        .eq("id", pedido.id)
        .is("pro_id", null)
        .in("status", ["scheduled", "matching"])
        .select("id");
      if (error) throw error;
      if (!ok?.length) throw new Error("Este pedido já foi aceito ou cancelado.");
      return diarista.nome;
    },
    onSuccess: (nome) => {
      toast.success(`Pedido passado para ${nome}. Ela e a cliente foram avisadas pelo app.`);
      setEscolhendo(null);
      qc.invalidateQueries({ queryKey: ["admin_acompanhar"] });
      qc.invalidateQueries({ queryKey: ["admin_all_orders"] });
    },
    onError: (e: Error) => toast.error(e.message || "Não foi possível passar o pedido."),
  });

  if (isLoading) {
    return (
      <div className="bg-card rounded-xl border border-border p-6 flex justify-center">
        <Loader2 className="w-5 h-5 animate-spin text-primary" />
      </div>
    );
  }

  const lista = data?.lista || [];

  return (
    <section className="space-y-3">
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="text-base font-bold text-foreground">Acompanhar agora</h2>
        <p className="text-xs text-muted-foreground">Atualiza sozinho a cada 30 segundos</p>
      </div>

      {lista.length === 0 ? (
        <div className="bg-card rounded-xl border border-border p-5 text-sm text-muted-foreground">
          Nenhum pedido pago em andamento. Quando uma cliente pagar, o pedido aparece aqui com cada etapa.
        </div>
      ) : (
        <div className="grid gap-3 lg:grid-cols-2">
          {lista.map((p) => {
            const pos = POSICAO[p.status] ?? 0;
            const cliente = data?.nomes.get(p.client_id)?.nome || "Cliente";
            const diarista = p.pro_id ? data?.nomes.get(p.pro_id)?.nome || "Diarista" : null;
            const semDiarista = !p.pro_id && pos === 0;
            const pago = data?.pagoEm.get(p.id);
            const horaDoServico = new Date(`${p.scheduled_date}T${p.scheduled_time}`);
            const limite = pago
              ? new Date(Math.min(new Date(pago).getTime() + 24 * 3600 * 1000, horaDoServico.getTime()))
              : horaDoServico;
            return (
              <div
                key={p.id}
                className={cn(
                  "bg-card rounded-xl border p-4 space-y-3",
                  semDiarista ? "border-warning/50" : "border-border",
                )}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="font-semibold text-foreground truncate">
                      {p.services?.name || "Serviço"} · {quando(p)}
                    </p>
                    <p className="text-xs text-muted-foreground mt-0.5 flex items-center gap-1 truncate">
                      <MapPin className="w-3 h-3 shrink-0" />
                      {cliente} · {p.addresses?.neighborhood || p.addresses?.city || "—"}
                    </p>
                  </div>
                  <button
                    onClick={() => navigate(`/admin/orders/${p.id}`)}
                    className="text-xs font-semibold text-primary hover:underline shrink-0"
                  >
                    Abrir
                  </button>
                </div>

                {/* etapas */}
                <ol className="flex items-center">
                  {ETAPAS.map((e, i) => (
                    <li key={e.chave} className="flex-1 flex flex-col items-center relative">
                      {i > 0 && (
                        <span
                          className={cn(
                            "absolute right-1/2 top-2.5 h-0.5 w-full -translate-y-1/2",
                            i <= pos ? "bg-primary" : "bg-border",
                          )}
                        />
                      )}
                      <span
                        className={cn(
                          "relative z-10 w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-bold",
                          i < pos || (i === pos && pos === 4)
                            ? "bg-primary text-primary-foreground"
                            : i === pos
                            ? "bg-primary/15 text-primary ring-2 ring-primary"
                            : "bg-muted text-muted-foreground",
                        )}
                      >
                        {i < pos || (i === pos && pos === 4) ? <Check className="w-3 h-3" strokeWidth={3} /> : i + 1}
                      </span>
                      <span
                        className={cn(
                          "mt-1 text-[10px] leading-tight text-center",
                          i <= pos ? "text-foreground font-medium" : "text-muted-foreground",
                        )}
                      >
                        {e.rotulo}
                      </span>
                    </li>
                  ))}
                </ol>

                {semDiarista ? (
                  <div className="rounded-lg bg-warning/10 p-3 flex flex-wrap items-center justify-between gap-2">
                    <p className="text-xs text-foreground flex items-center gap-1.5">
                      <Clock className="w-3.5 h-3.5 text-warning shrink-0" />
                      <span>
                        <b>Nenhuma diarista aceitou ainda.</b> O dinheiro volta para a cliente {falta(limite, agora)}.
                      </span>
                    </p>
                    <button
                      onClick={() => setEscolhendo(p)}
                      className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-primary text-primary-foreground text-xs font-semibold hover:opacity-90"
                    >
                      <UserPlus className="w-3.5 h-3.5" />
                      Escolher diarista
                    </button>
                  </div>
                ) : (
                  <p className="text-xs text-foreground flex items-center gap-1.5">
                    <UserCheck className="w-3.5 h-3.5 text-primary shrink-0" />
                    <span>
                      Diarista: <b>{diarista}</b>
                      {p.status === "confirmed" && " · aceitou e vai no dia marcado"}
                      {p.status === "en_route" && " · avisou que está a caminho"}
                      {p.status === "in_progress" && " · está fazendo o serviço"}
                      {p.status === "completed" && " · terminou; falta a cliente avaliar para liberar o pagamento dela"}
                    </span>
                  </p>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* escolher diarista */}
      {escolhendo && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-background/80 backdrop-blur-sm" onClick={() => setEscolhendo(null)} />
          <div className="relative w-full max-w-md bg-card rounded-2xl border border-border shadow-xl p-5 max-h-[80vh] flex flex-col">
            <div className="flex items-start justify-between gap-3 mb-1">
              <h3 className="text-lg font-bold text-foreground">Escolher diarista</h3>
              <button onClick={() => setEscolhendo(null)} aria-label="Fechar" className="text-muted-foreground hover:text-foreground">
                <X className="w-5 h-5" />
              </button>
            </div>
            <p className="text-xs text-muted-foreground mb-4">
              {escolhendo.services?.name} · {quando(escolhendo)}. Use quando você já combinou com ela. Ela e a cliente
              recebem o aviso no app e o reembolso automático é cancelado.
            </p>
            <div className="overflow-y-auto space-y-2">
              {diaristas.length === 0 && <p className="text-sm text-muted-foreground">Carregando diaristas aprovadas…</p>}
              {diaristas.map((d) => (
                <button
                  key={d.user_id}
                  disabled={atribuir.isPending}
                  onClick={() => atribuir.mutate({ pedido: escolhendo, diarista: d })}
                  className="w-full flex items-center justify-between gap-3 p-3 rounded-xl border border-border hover:border-primary/50 hover:bg-accent/40 text-left transition-colors disabled:opacity-50"
                >
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-foreground truncate">{d.nome}</p>
                    <p className="text-[11px] text-muted-foreground">
                      {d.emOperacao
                        ? "Usando o app"
                        : d.last_seen_at
                        ? `Não abre o app desde ${new Date(d.last_seen_at).toLocaleDateString("pt-BR")}: avise por fora`
                        : "Nunca abriu o app: avise por fora"}
                    </p>
                  </div>
                  <span
                    className={cn(
                      "text-[10px] font-bold px-2 py-0.5 rounded-full shrink-0",
                      d.emOperacao ? "bg-success/10 text-success" : "bg-warning/10 text-warning",
                    )}
                  >
                    {d.emOperacao ? "Ativa" : "Parada"}
                  </span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
