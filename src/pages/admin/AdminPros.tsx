import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { AdminLayout } from "@/components/admin/AdminLayout";
import { AdminTable } from "@/components/ui/AdminTable";
import { Search, Star } from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";

export default function AdminPros() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>("all");

  const { data: pros = [], isLoading } = useQuery({
    queryKey: ["admin_all_pros"],
    queryFn: async () => {
      const { data: proProfiles, error } = await supabase
        .from("pro_profiles")
        .select("*")
        .order("created_at", { ascending: false });
      if (error) {
        console.error("admin_all_pros error:", error);
        return [];
      }
      if (!proProfiles || proProfiles.length === 0) return [];

      const userIds = proProfiles.map(p => p.user_id);
      const [{ data: profiles }, { data: docs }, { data: aparelhos }, { data: pedidos }] = await Promise.all([
        supabase.from("profiles").select("user_id, full_name, avatar_url, phone, conta_de_teste" as never).in("user_id", userIds),
        supabase.from("pro_documents").select("user_id, doc_type, status, created_at").in("user_id", userIds),
        supabase.from("device_tokens" as never).select("user_id").in("user_id", userIds),
        supabase.from("orders").select("pro_id, status").in("pro_id", userIds),
      ]);

      const profileMap = new Map(((profiles || []) as any[]).map(p => [p.user_id, p]));
      const comApp = new Set(((aparelhos || []) as any[]).map(a => a.user_id));
      const trintaDias = Date.now() - 30 * 24 * 3600 * 1000;
      return proProfiles
        .filter(pro => !profileMap.get(pro.user_id)?.conta_de_teste) // contas de teste e demonstração ficam fora
        .map((pro: any) => {
          // último envio de cada documento obrigatório
          const ultimo = new Map<string, any>();
          ((docs || []) as any[])
            .filter(d => d.user_id === pro.user_id && ["id_front", "id_back", "selfie"].includes(d.doc_type))
            .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)))
            .forEach(d => ultimo.set(d.doc_type, d));
          const enviados = ultimo.size;
          const aprovados = [...ultimo.values()].filter(d => d.status === "approved").length;
          const pendentes = [...ultimo.values()].filter(d => d.status === "pending").length;
          const recusados = [...ultimo.values()].filter(d => d.status === "rejected").length;
          const visto = pro.last_seen_at ? new Date(pro.last_seen_at).getTime() : 0;
          const meus = ((pedidos || []) as any[]).filter(o => o.pro_id === pro.user_id);
          // situação em palavras simples, do jeito que a operação precisa saber
          let situacao: { chave: string; rotulo: string; cor: string; detalhe: string };
          if (pro.status === "suspended" || pro.status === "rejected") {
            situacao = { chave: "bloqueada", rotulo: pro.status === "suspended" ? "Suspensa" : "Reprovada", cor: "bg-destructive/10 text-destructive", detalhe: "Não recebe pedidos" };
          } else if (pro.verified && pro.status === "active" && visto > trintaDias) {
            situacao = { chave: "ativa", rotulo: "Recebendo pedidos", cor: "bg-success/10 text-success", detalhe: comApp.has(pro.user_id) ? "Com o app instalado" : "Usa pelo navegador (sem aviso no celular)" };
          } else if (pro.verified) {
            situacao = { chave: "parada", rotulo: "Aprovada, mas parada", cor: "bg-warning/10 text-warning", detalhe: pro.status !== "active" ? "Cadastro antigo: precisa reativar" : "Não abre o app há mais de 30 dias" };
          } else if (enviados >= 3 && pendentes > 0) {
            situacao = { chave: "analisar", rotulo: "Falta você aprovar", cor: "bg-primary/10 text-primary", detalhe: aprovados + " de 3 aprovados, " + pendentes + " esperando você" };
          } else if (recusados > 0) {
            situacao = { chave: "incompleta", rotulo: "Documento recusado", cor: "bg-muted text-muted-foreground", detalhe: "Ela precisa enviar de novo (" + recusados + " recusado" + (recusados > 1 ? "s" : "") + ")" };
          } else {
            situacao = { chave: "incompleta", rotulo: "Cadastro incompleto", cor: "bg-muted text-muted-foreground", detalhe: "Enviou " + enviados + " de 3 documentos" };
          }
          return {
            ...pro,
            profiles: profileMap.get(pro.user_id) || null,
            situacao,
            visto,
            aFazer: meus.filter(o => ["confirmed", "en_route", "in_progress"].includes(o.status)).length,
            feitos: meus.filter(o => ["completed", "rated", "paid_out"].includes(o.status)).length,
          };
        })
        .sort((a: any, b: any) => {
          const ordem = ["analisar", "ativa", "parada", "incompleta", "bloqueada"];
          return ordem.indexOf(a.situacao.chave) - ordem.indexOf(b.situacao.chave) || b.visto - a.visto;
        });
    },
  });

  const filteredPros = pros.filter((pro: any) => {
    const q = search.toLowerCase();
    const matchesSearch =
      (pro.profiles?.full_name || "").toLowerCase().includes(q) || (pro.profiles?.phone || "").includes(search);
    return matchesSearch && (statusFilter === "all" || pro.situacao.chave === statusFilter);
  });

  const columns = [
    { 
      key: "name", 
      header: "Nome",
      render: (p: any) => (
        <div className="flex items-center gap-3">
          <div className="w-8 h-8 rounded-full bg-primary/10 flex items-center justify-center text-primary text-sm font-medium">
            {(p.profiles?.full_name || "?")[0]}
          </div>
          <div className="min-w-0">
            <p className="truncate">{p.profiles?.full_name || "Sem nome"}</p>
            <p className="text-[11px] text-muted-foreground">{p.profiles?.phone || "sem telefone"}</p>
          </div>
        </div>
      )
    },
    {
      key: "situacao",
      header: "Situação",
      render: (p: any) => (
        <div>
          <span className={"inline-flex px-2 py-0.5 rounded-full text-xs font-semibold whitespace-nowrap " + p.situacao.cor}>
            {p.situacao.rotulo}
          </span>
          <p className="text-[11px] text-muted-foreground mt-0.5">{p.situacao.detalhe}</p>
        </div>
      ),
    },
    {
      key: "visto",
      header: "Abriu o app",
      render: (p: any) => (
        <span className="whitespace-nowrap text-sm">{p.visto ? new Date(p.visto).toLocaleDateString("pt-BR") : "Nunca"}</span>
      ),
    },
    { key: "aFazer", header: "Vai fazer", render: (p: any) => p.aFazer },
    { key: "feitos", header: "Já fez", render: (p: any) => p.feitos },
    {
      key: "rating",
      header: "Nota",
      hideOnMobile: true,
      render: (p: any) =>
        p.feitos > 0 ? (
          <div className="flex items-center gap-1">
            <Star className="w-4 h-4 fill-warning text-warning" />
            <span>{Number(p.rating || 0).toFixed(1)}</span>
          </div>
        ) : (
          <span className="text-xs text-muted-foreground">Sem nota</span>
        ),
    },
  ];

  return (
    <AdminLayout fixo>
      <div>
        <h1 className="text-2xl font-bold text-foreground">Diaristas</h1>
        <p className="text-muted-foreground">Quem está recebendo pedido, quem está parada e quem falta aprovar</p>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {[
          { chave: "ativa", titulo: "Recebendo pedidos", cor: "text-success" },
          { chave: "analisar", titulo: "Falta você aprovar", cor: "text-primary" },
          { chave: "parada", titulo: "Aprovadas, mas paradas", cor: "text-warning" },
          { chave: "incompleta", titulo: "Cadastro incompleto ou recusado", cor: "text-muted-foreground" },
        ].map((c) => (
          <button
            key={c.chave}
            onClick={() => setStatusFilter(statusFilter === c.chave ? "all" : c.chave)}
            className={"text-left rounded-xl border p-3 transition-colors " + (statusFilter === c.chave ? "border-primary bg-primary/5" : "border-border bg-card hover:border-primary/40")}
          >
            <p className="text-xs text-muted-foreground">{c.titulo}</p>
            <p className={"text-xl font-bold " + c.cor}>{pros.filter((p: any) => p.situacao.chave === c.chave).length}</p>
          </button>
        ))}
      </div>

      <div className="flex flex-col sm:flex-row gap-4">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-muted-foreground" />
          <input
            type="text"
            placeholder="Buscar por nome ou telefone"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full pl-10 pr-4 py-2.5 rounded-xl border border-input bg-background text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary"
          />
        </div>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="px-4 py-2.5 rounded-xl border border-input bg-background text-foreground focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary"
        >
          <option value="all">Todas ({pros.length})</option>
          <option value="ativa">Recebendo pedidos</option>
          <option value="analisar">Falta você aprovar</option>
          <option value="parada">Aprovadas, mas paradas</option>
          <option value="incompleta">Cadastro incompleto ou recusado</option>
          <option value="bloqueada">Suspensas ou reprovadas</option>
        </select>
      </div>

      {isLoading ? (
        <div className="bg-card rounded-xl border border-border p-8 text-center text-muted-foreground animate-pulse">
          Carregando diaristas...
        </div>
      ) : (
        <div className="admin-rolagem bg-card rounded-xl border border-border card-shadow">
          <AdminTable
            columns={columns}
            data={filteredPros}
            keyField="id"
            onRowClick={(pro) => {
              const uid = pro.user_id;
              // Seed the detail cache for instant render
              qc.setQueryData(["admin_pro_detail", uid], (old: any) =>
                old ?? { ...(pro.profiles || {}), ...pro, metrics: null }
              );
              // Prefetch full detail, docs, and recent orders in background
              qc.prefetchQuery({
                queryKey: ["admin_pro_detail", uid],
                queryFn: async () => {
                  const [{ data: profile }, { data: proProfile }, { data: metrics }] = await Promise.all([
                    supabase.from("profiles").select("*").eq("user_id", uid).maybeSingle(),
                    supabase.from("pro_profiles").select("*").eq("user_id", uid).maybeSingle(),
                    supabase.from("pro_metrics").select("*").eq("user_id", uid).maybeSingle(),
                  ]);
                  if (!profile || !proProfile) return null;
                  return { ...profile, ...proProfile, metrics };
                },
              });
              qc.prefetchQuery({
                queryKey: ["admin_pro_docs", uid],
                queryFn: async () => {
                  const { data } = await supabase.from("pro_documents").select("*").eq("user_id", uid);
                  return data || [];
                },
              });
              qc.prefetchQuery({
                queryKey: ["admin_pro_orders", uid],
                queryFn: async () => {
                  const { data } = await supabase
                    .from("orders")
                    .select("*, services(name)")
                    .eq("pro_id", uid)
                    .order("created_at", { ascending: false })
                    .limit(8);
                  return data || [];
                },
              });
              navigate(`/admin/pros/${uid}`);
            }}
          />
        </div>
      )}
    </AdminLayout>
  );
}
