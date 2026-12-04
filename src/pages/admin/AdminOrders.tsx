import { useState, useMemo } from "react";
import { useNavigate } from "react-router-dom";
import { AdminLayout } from "@/components/admin/AdminLayout";
import { AdminTable } from "@/components/ui/AdminTable";
import { StatusBadge } from "@/components/ui/StatusBadge";
import { Search, X } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { AcompanharPedidos } from "@/components/admin/AcompanharPedidos";
import { parseLocalDate, cn } from "@/lib/utils";
import { AdminDateFilter, presetToRange, type DatePreset, type DateRange } from "@/components/admin/AdminDateFilter";

/** Qual data o filtro de período usa */
type DateField = "created_at" | "scheduled_date";
type Aba = "agora" | "todos" | "diaristas";

type Linha = {
  id: string;
  status: string;
  scheduled_date: string;
  scheduled_time: string;
  created_at: string;
  client_id: string;
  pro_id: string | null;
  total_price: number;
  discount: number | null;
  commission_percent: number | null;
  services: { name: string } | null;
  addresses: { neighborhood: string | null; city: string | null } | null;
};

const reais = (v: number) => `R$ ${Number(v || 0).toFixed(2).replace(".", ",")}`;

/** Pedido que rendeu ou vai render dinheiro (pago e não cancelado). */
const VALE = ["scheduled", "matching", "confirmed", "en_route", "in_progress", "completed", "rated", "paid_out", "in_review"];
const FEITO = ["completed", "rated", "paid_out"];
const A_FAZER = ["confirmed", "en_route", "in_progress"];

const PAGAMENTO: Record<string, { rotulo: string; cor: string }> = {
  confirmed: { rotulo: "Pago", cor: "bg-success/10 text-success" },
  pending: { rotulo: "Aguardando", cor: "bg-warning/10 text-warning" },
  refunded: { rotulo: "Devolvido", cor: "bg-muted text-muted-foreground" },
  refund_requested: { rotulo: "Devolução parada no Asaas", cor: "bg-destructive/10 text-destructive" },
  cancelled: { rotulo: "Cancelado", cor: "bg-muted text-muted-foreground" },
  overdue: { rotulo: "Vencido", cor: "bg-destructive/10 text-destructive" },
};

const campo =
  "px-3 py-2 rounded-xl border border-input bg-background text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary";

export default function AdminOrders() {
  const navigate = useNavigate();
  const [aba, setAba] = useState<Aba>("agora");
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [proFilter, setProFilter] = useState("all");
  const [serviceFilter, setServiceFilter] = useState("all");
  const [datePreset, setDatePreset] = useState<DatePreset>("tudo");
  const [dateRange, setDateRange] = useState<DateRange>(presetToRange("tudo"));
  const [dateField, setDateField] = useState<DateField>("scheduled_date");

  const { data: orders = [] } = useQuery({
    queryKey: ["admin_all_orders", dateField, dateRange.from, dateRange.to],
    queryFn: async (): Promise<Linha[]> => {
      let query = supabase
        .from("orders")
        .select(
          `id, total_price, discount, commission_percent, status, scheduled_date, scheduled_time,
           created_at, client_id, pro_id, services(name), addresses(neighborhood, city)`,
        )
        .order("scheduled_date", { ascending: false })
        .order("scheduled_time", { ascending: false })
        .limit(500);
      // created_at é timestamptz; scheduled_date é date — os limites do dia
      // precisam de tratamento diferente para incluir o dia inteiro.
      if (dateRange.from) {
        query =
          dateField === "created_at"
            ? query.gte("created_at", new Date(`${dateRange.from}T00:00:00`).toISOString())
            : query.gte("scheduled_date", dateRange.from);
      }
      if (dateRange.to) {
        query =
          dateField === "created_at"
            ? query.lte("created_at", new Date(`${dateRange.to}T23:59:59.999`).toISOString())
            : query.lte("scheduled_date", dateRange.to);
      }
      const { data, error } = await query;
      if (error) console.error("admin_all_orders error:", error);
      return (data || []) as unknown as Linha[];
    },
  });

  const pessoasIds = useMemo(
    () => Array.from(new Set(orders.flatMap((o) => [o.client_id, o.pro_id]).filter(Boolean))) as string[],
    [orders],
  );

  // nomes, e-mails, contas de teste e situação do pagamento de cada pedido
  const { data: extra } = useQuery({
    queryKey: ["admin_orders_extra", pessoasIds, orders.length],
    enabled: orders.length > 0,
    queryFn: async () => {
      const [perfis, emails, pagamentos] = await Promise.all([
        supabase.from("profiles").select("user_id, full_name, conta_de_teste" as never).in("user_id", pessoasIds),
        supabase.rpc("get_users_emails", { _user_ids: pessoasIds }),
        supabase
          .from("payments")
          .select("order_id, status, method, created_at")
          .in("order_id", orders.map((o) => o.id))
          .order("created_at", { ascending: true }),
      ]);
      const pessoas: Record<string, { name: string; email: string; teste: boolean }> = {};
      ((perfis.data || []) as unknown as { user_id: string; full_name: string | null; conta_de_teste: boolean }[]).forEach((p) => {
        pessoas[p.user_id] = { name: p.full_name || "", email: "", teste: !!p.conta_de_teste };
      });
      ((emails.data || []) as { user_id: string; email: string }[]).forEach((e) => {
        pessoas[e.user_id] = { ...(pessoas[e.user_id] || { name: "", teste: false }), email: e.email || "" };
      });
      // o último pagamento de cada pedido é o que vale
      const pago: Record<string, { status: string; method: string }> = {};
      ((pagamentos.data || []) as { order_id: string; status: string; method: string }[]).forEach((p) => {
        pago[p.order_id] = { status: p.status, method: p.method };
      });
      return { pessoas, pago };
    },
  });

  const pessoas = extra?.pessoas || {};
  const pago = extra?.pago || {};

  // dinheiro de um pedido: quanto a cliente pagou, quanto fica e quanto a diarista recebe
  const conta = (o: Linha) => {
    const cheio = Number(o.total_price || 0) + Number(o.discount || 0);
    const comissao = o.commission_percent == null ? 20 : Number(o.commission_percent);
    const diarista = o.pro_id ? cheio * (1 - comissao / 100) : 0;
    const total = Number(o.total_price || 0);
    return { total, diarista, fica: o.pro_id ? total - diarista : 0, comissao };
  };

  const semTeste = useMemo(() => orders.filter((o) => !pessoas[o.client_id]?.teste), [orders, pessoas]);

  const servicos = useMemo(
    () => Array.from(new Set(semTeste.map((o) => o.services?.name).filter(Boolean))) as string[],
    [semTeste],
  );
  const diaristas = useMemo(
    () =>
      Array.from(new Set(semTeste.map((o) => o.pro_id).filter(Boolean)) as Set<string>)
        .map((id) => ({ id, nome: pessoas[id]?.name || "Sem nome" }))
        .sort((a, b) => a.nome.localeCompare(b.nome)),
    [semTeste, pessoas],
  );

  const filtrados = semTeste.filter((o) => {
    const c = pessoas[o.client_id] || { name: "", email: "" };
    const d = o.pro_id ? pessoas[o.pro_id]?.name || "" : "";
    const q = search.trim().toLowerCase();
    if (
      q &&
      !(
        o.id.toLowerCase().includes(q) ||
        (o.services?.name || "").toLowerCase().includes(q) ||
        c.name.toLowerCase().includes(q) ||
        c.email.toLowerCase().includes(q) ||
        d.toLowerCase().includes(q) ||
        (o.addresses?.neighborhood || "").toLowerCase().includes(q)
      )
    )
      return false;
    if (statusFilter === "sem_diarista") {
      if (o.pro_id || !["scheduled", "matching"].includes(o.status)) return false;
    } else if (statusFilter !== "all" && o.status !== statusFilter) return false;
    if (proFilter !== "all" && o.pro_id !== proFilter) return false;
    if (serviceFilter !== "all" && o.services?.name !== serviceFilter) return false;
    return true;
  });

  const resumo = useMemo(() => {
    const validos = filtrados.filter((o) => VALE.includes(o.status) && pago[o.id]?.status === "confirmed");
    const total = validos.reduce((s, o) => s + conta(o).total, 0);
    const paraDiaristas = validos.reduce((s, o) => s + conta(o).diarista, 0);
    return {
      pedidos: filtrados.length,
      pagos: validos.length,
      total,
      paraDiaristas,
      fica: validos.reduce((s, o) => s + conta(o).fica, 0),
      concluidos: filtrados.filter((o) => FEITO.includes(o.status)).length,
      cancelados: filtrados.filter((o) => o.status === "cancelled").length,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filtrados, pago]);

  // uma linha por diarista: o que aceitou, o que fez e quanto recebe
  const porDiarista = useMemo(() => {
    const mapa = new Map<
      string,
      { id: string; nome: string; aFazer: number; feitos: number; cancelados: number; aReceber: number; recebe: number; servicos: Record<string, number> }
    >();
    for (const o of filtrados) {
      if (!o.pro_id) continue;
      const linha =
        mapa.get(o.pro_id) ||
        { id: o.pro_id, nome: pessoas[o.pro_id]?.name || "Sem nome", aFazer: 0, feitos: 0, cancelados: 0, aReceber: 0, recebe: 0, servicos: {} };
      const nome = o.services?.name || "Serviço";
      if (A_FAZER.includes(o.status)) {
        linha.aFazer += 1;
        linha.aReceber += conta(o).diarista;
        linha.servicos[nome] = (linha.servicos[nome] || 0) + 1;
      } else if (FEITO.includes(o.status)) {
        linha.feitos += 1;
        linha.recebe += conta(o).diarista;
        linha.servicos[nome] = (linha.servicos[nome] || 0) + 1;
      } else if (o.status === "cancelled") {
        linha.cancelados += 1;
      }
      mapa.set(o.pro_id, linha);
    }
    return Array.from(mapa.values()).sort((a, b) => b.recebe + b.aReceber - (a.recebe + a.aReceber));
  }, [filtrados, pessoas]);

  const temFiltro =
    !!search || statusFilter !== "all" || proFilter !== "all" || serviceFilter !== "all" || datePreset !== "tudo";
  const limpar = () => {
    setSearch("");
    setStatusFilter("all");
    setProFilter("all");
    setServiceFilter("all");
    setDatePreset("tudo");
    setDateRange(presetToRange("tudo"));
  };

  const columns = [
    {
      key: "date",
      header: "Dia do serviço",
      render: (o: Linha) => (
        <span className="whitespace-nowrap">
          {parseLocalDate(o.scheduled_date).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" })} às{" "}
          {String(o.scheduled_time || "").slice(0, 5)}
        </span>
      ),
    },
    { key: "service", header: "Serviço", render: (o: Linha) => o.services?.name || "—" },
    {
      key: "client",
      header: "Cliente",
      render: (o: Linha) => (
        <div className="min-w-0">
          <p className="truncate">{pessoas[o.client_id]?.name || "—"}</p>
          <p className="text-[11px] text-muted-foreground truncate">{o.addresses?.neighborhood || o.addresses?.city || ""}</p>
        </div>
      ),
    },
    {
      key: "pro",
      header: "Quem aceitou",
      render: (o: Linha) =>
        o.pro_id ? (
          pessoas[o.pro_id]?.name || "—"
        ) : ["scheduled", "matching"].includes(o.status) ? (
          <span className="text-xs font-semibold text-warning">Aguardando aceitar</span>
        ) : (
          <span className="text-xs text-muted-foreground">Ninguém</span>
        ),
    },
    {
      key: "total",
      header: "Valor",
      render: (o: Linha) => <span className="whitespace-nowrap font-medium">{reais(conta(o).total)}</span>,
    },
    {
      key: "diarista",
      header: "Diarista recebe",
      className: "whitespace-nowrap",
      hideOnMobile: true,
      render: (o: Linha) => (o.pro_id ? <span className="whitespace-nowrap">{reais(conta(o).diarista)}</span> : "—"),
    },
    {
      key: "fica",
      header: "Fica no Já Limpo",
      className: "whitespace-nowrap",
      hideOnMobile: true,
      render: (o: Linha) =>
        o.pro_id ? (
          <span className="whitespace-nowrap">
            {reais(conta(o).fica)} <span className="text-[11px] text-muted-foreground">({conta(o).comissao}%)</span>
          </span>
        ) : (
          "—"
        ),
    },
    {
      key: "pagamento",
      header: "Pagamento",
      render: (o: Linha) => {
        const p = pago[o.id];
        if (!p) return <span className="text-xs text-muted-foreground">Não pagou</span>;
        const info = PAGAMENTO[p.status] || { rotulo: p.status, cor: "bg-muted text-muted-foreground" };
        return (
          <span className={cn("inline-flex px-2 py-0.5 rounded-full text-xs font-medium whitespace-nowrap", info.cor)}>
            {info.rotulo}
            {p.method ? ` · ${p.method === "pix" ? "Pix" : "Cartão"}` : ""}
          </span>
        );
      },
    },
    { key: "status", header: "Situação", render: (o: Linha) => <StatusBadge status={o.status} /> },
  ];

  const abas: { id: Aba; rotulo: string }[] = [
    { id: "agora", rotulo: "Acompanhar agora" },
    { id: "todos", rotulo: "Todos os pedidos" },
    { id: "diaristas", rotulo: "Por diarista" },
  ];

  const Filtros = () => (
    <div className="bg-card rounded-xl border border-border p-3 space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-[220px]">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
          <input
            type="text"
            placeholder="Buscar cliente, diarista, serviço ou bairro"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className={cn(campo, "w-full pl-9")}
          />
        </div>
        <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className={campo} aria-label="Situação">
          <option value="all">Todas as situações</option>
          <option value="sem_diarista">Pago, aguardando diarista</option>
          <option value="confirmed">Diarista aceitou</option>
          <option value="en_route">A caminho</option>
          <option value="in_progress">Em andamento</option>
          <option value="completed">Concluído (falta avaliar)</option>
          <option value="rated">Avaliado</option>
          <option value="paid_out">Repasse feito</option>
          <option value="draft">Falta pagar</option>
          <option value="cancelled">Cancelado</option>
          <option value="in_review">Em análise</option>
        </select>
        <select value={proFilter} onChange={(e) => setProFilter(e.target.value)} className={campo} aria-label="Diarista">
          <option value="all">Todas as diaristas</option>
          {diaristas.map((d) => (
            <option key={d.id} value={d.id}>
              {d.nome}
            </option>
          ))}
        </select>
        <select value={serviceFilter} onChange={(e) => setServiceFilter(e.target.value)} className={campo} aria-label="Serviço">
          <option value="all">Todos os serviços</option>
          {servicos.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <AdminDateFilter
          preset={datePreset}
          range={dateRange}
          onChange={(p, r) => {
            setDatePreset(p);
            setDateRange(r);
          }}
        />
        <select value={dateField} onChange={(e) => setDateField(e.target.value as DateField)} className={campo} aria-label="Qual data filtrar">
          <option value="scheduled_date">pelo dia do serviço</option>
          <option value="created_at">pelo dia em que pediu</option>
        </select>
        {temFiltro && (
          <button onClick={limpar} className="inline-flex items-center gap-1 text-xs font-semibold text-primary hover:underline">
            <X className="w-3.5 h-3.5" /> Limpar filtros
          </button>
        )}
      </div>
    </div>
  );

  const Cartao = ({ titulo, valor, nota, destaque }: { titulo: string; valor: string; nota?: string; destaque?: boolean }) => (
    <div className={cn("rounded-xl border p-3", destaque ? "border-success/30 bg-success/5" : "border-border bg-card")}>
      <p className="text-xs text-muted-foreground">{titulo}</p>
      <p className={cn("text-lg font-bold", destaque ? "text-success" : "text-foreground")}>{valor}</p>
      {nota && <p className="text-[11px] text-muted-foreground mt-0.5">{nota}</p>}
    </div>
  );

  return (
    <AdminLayout>
      <div>
        <h1 className="text-2xl font-bold text-foreground">Pedidos</h1>
        <p className="text-muted-foreground">Quem pediu, quem aceitou, em que etapa está e quanto cada um recebe</p>
      </div>

      <div className="flex gap-1 p-1 rounded-xl bg-accent/60 border border-border/60 w-full sm:w-fit overflow-x-auto">
        {abas.map((a) => (
          <button
            key={a.id}
            onClick={() => setAba(a.id)}
            className={cn(
              "px-4 py-2 rounded-lg text-sm font-medium whitespace-nowrap transition-colors",
              aba === a.id ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {a.rotulo}
          </button>
        ))}
      </div>

      {aba === "agora" && <AcompanharPedidos />}

      {aba !== "agora" && (
        <>
          {Filtros()}

          <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
            <Cartao titulo="Pedidos na lista" valor={String(resumo.pedidos)} nota={`${resumo.pagos} pagos · ${resumo.cancelados} cancelados`} />
            <Cartao titulo="Clientes pagaram" valor={reais(resumo.total)} nota="só pedidos pagos e não cancelados" />
            <Cartao titulo="Vai para as diaristas" valor={reais(resumo.paraDiaristas)} />
            <Cartao titulo="Fica no Já Limpo" valor={reais(resumo.fica)} destaque />
            <Cartao titulo="Serviços concluídos" valor={String(resumo.concluidos)} />
          </div>
        </>
      )}

      {aba === "todos" && (
        <div className="bg-card rounded-xl border border-border card-shadow max-h-[65vh] overflow-auto overscroll-contain">
          <AdminTable columns={columns} data={filtrados} keyField="id" onRowClick={(o) => navigate(`/admin/orders/${o.id}`)} />
        </div>
      )}

      {aba === "diaristas" && (
        <div className="bg-card rounded-xl border border-border card-shadow max-h-[65vh] overflow-auto overscroll-contain">
          {porDiarista.length === 0 ? (
            <p className="p-8 text-center text-sm text-muted-foreground">
              Nenhuma diarista aceitou pedido neste filtro ainda.
            </p>
          ) : (
            <AdminTable
              columns={[
                { key: "nome", header: "Diarista", render: (d: (typeof porDiarista)[number]) => <span className="font-semibold">{d.nome}</span> },
                { key: "aFazer", header: "Aceitou e vai fazer", render: (d: (typeof porDiarista)[number]) => String(d.aFazer) },
                { key: "feitos", header: "Já fez", render: (d: (typeof porDiarista)[number]) => String(d.feitos) },
                {
                  key: "servicos",
                  header: "Quais serviços",
                  render: (d: (typeof porDiarista)[number]) =>
                    Object.entries(d.servicos)
                      .map(([nome, n]) => `${n}× ${nome}`)
                      .join(", ") || "—",
                },
                { key: "aReceber", header: "Vai receber", render: (d: (typeof porDiarista)[number]) => reais(d.aReceber) },
                {
                  key: "recebe",
                  header: "Ganhou (feitos)",
                  render: (d: (typeof porDiarista)[number]) => <span className="font-semibold text-success">{reais(d.recebe)}</span>,
                },
                { key: "cancelados", header: "Cancelados", hideOnMobile: true, render: (d: (typeof porDiarista)[number]) => String(d.cancelados) },
              ]}
              data={porDiarista}
              keyField="id"
              onRowClick={(d) => {
                setProFilter(d.id);
                setAba("todos");
              }}
            />
          )}
        </div>
      )}
    </AdminLayout>
  );
}
