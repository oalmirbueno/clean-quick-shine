import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

// Reembolso automático do pedido pago que ninguém aceitou.
// Chamada pelo agendador do banco a cada 10 minutos (sem dados de entrada).
// Quem decide o que entra é o banco (função pedidos_para_reembolso): pedido
// pago, ainda sem diarista, há 24 horas ou com o horário do serviço já vencido.
// A chamada é aberta de propósito: ela não recebe nenhum parâmetro, então não
// dá para apontá-la para um pedido que não se encaixe na regra.

const json = (body: Record<string, unknown>, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const reais = (v: unknown) => `R$ ${Number(v).toFixed(2).replace(".", ",")}`;

serve(async () => {
  const db = createClient(
    Deno.env.get("SUPABASE_URL") ?? "",
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "",
  );

  const apiKey = Deno.env.get("Asaas")?.trim() || Deno.env.get("ASAAS_API_KEY");
  const ambiente = Deno.env.get("ASAAS_ENVIRONMENT");
  if (!apiKey || !ambiente || !["sandbox", "production"].includes(ambiente)) {
    console.error("Asaas não configurado: nenhum reembolso feito");
    return json({ error: "Asaas não configurado" }, 500);
  }
  const baseUrl = ambiente === "production" ? "https://api.asaas.com/v3" : "https://sandbox.asaas.com/api/v3";

  const { data: fila, error } = await db.rpc("pedidos_para_reembolso");
  if (error) {
    console.error("Erro ao listar pedidos:", error);
    return json({ error: "Falha ao listar pedidos" }, 500);
  }

  const { data: admins } = await db.from("user_roles").select("user_id").eq("role", "admin");
  const avisarAdmins = async (title: string, message: string, orderId: string) => {
    if (!admins?.length) return;
    await db.from("notifications").insert(
      admins.map((a) => ({ user_id: a.user_id, title, message, type: "admin_order", read: false, data: { order_id: orderId } })),
    );
  };

  const resultado: Record<string, unknown>[] = [];

  for (const p of (fila ?? []) as Record<string, any>[]) {
    const pelaCliente = p.origem === "cliente_cancelou";
    const devolvido = p.valor != null ? Number(p.valor) : Number(p.amount);

    // 1) Tira o pedido do mural ANTES de mexer no dinheiro: se uma diarista
    //    aceitar neste instante, esta troca não acontece e nada é devolvido.
    if (!p.ja_cancelado) {
      const { data: travado } = await db
        .from("orders")
        .update({
          status: "cancelled",
          notes: `${p.notes ? p.notes + "\n\n" : ""}[REEMBOLSO AUTOMÁTICO] ${p.motivo}`,
          updated_at: new Date().toISOString(),
        })
        .eq("id", p.order_id)
        .is("pro_id", null)
        .in("status", ["scheduled", "matching"])
        .select("id");
      if (!travado?.length) continue; // alguém aceitou ou cancelou no meio do caminho
    }

    await db.from("reembolsos_automaticos").upsert(
      { order_id: p.order_id, motivo: p.motivo, origem: p.origem ?? "sem_aceite", tentativas: (p.tentativas ?? 0) + 1, ultima_tentativa_em: new Date().toISOString() },
      { onConflict: "order_id" },
    );

    // 2) Devolve o dinheiro no Asaas.
    let ok = false;
    let erro = "";
    try {
      const r = await fetch(`${baseUrl}/payments/${p.asaas_payment_id}/refund`, {
        method: "POST",
        headers: { "Content-Type": "application/json", access_token: apiKey },
        // valor nulo = devolve tudo; com multa, devolve só a parte da cliente
        body: JSON.stringify({
          description: `Já Limpo: ${p.motivo}`,
          ...(p.valor != null && Number(p.valor) < Number(p.amount) ? { value: Number(p.valor) } : {}),
        }),
      });
      const corpo = await r.json().catch(() => ({}));
      ok = r.ok;
      if (!ok) erro = corpo?.errors?.[0]?.description || `Asaas respondeu ${r.status}`;
      if (ok) {
        await db.from("payments")
          .update({ status: "refunded", asaas_status: corpo?.status || "REFUNDED", updated_at: new Date().toISOString() })
          .eq("id", p.payment_id);
      }
    } catch (e) {
      erro = String(e);
    }

    if (ok) {
      await db.from("reembolsos_automaticos")
        .update({ feito_em: new Date().toISOString(), ultimo_erro: null })
        .eq("order_id", p.order_id);
      await db.from("notifications").insert({
        user_id: p.client_id,
        title: "Devolvemos o seu pagamento 💰",
        message: pelaCliente
          ? `Seu pedido de ${p.servico} foi cancelado e devolvemos ${reais(devolvido)} pelo mesmo meio do pagamento${Number(p.multa) > 0 ? ` (multa de ${reais(p.multa)} pelo cancelamento em cima da hora)` : ""}. No Pix cai em instantes; no cartão pode levar até 7 dias úteis.`
          : `Nenhuma diarista conseguiu aceitar o seu pedido de ${p.servico} a tempo, então cancelamos e devolvemos ${reais(devolvido)} pelo mesmo meio do pagamento. No Pix cai em instantes; no cartão pode levar até 7 dias úteis. Você pode agendar de novo quando quiser.`,
        type: "success",
        read: false,
        data: { order_id: p.order_id, refund: true },
      });
      await avisarAdmins(
        pelaCliente ? "Cliente cancelou: valor devolvido" : "Pedido sem diarista foi reembolsado",
        pelaCliente
          ? `${p.servico} de ${p.quando}: a cliente cancelou e recebeu ${reais(devolvido)} de volta.${Number(p.multa) > 0 ? ` Ficou uma multa de ${reais(p.multa)}; pelos termos, metade é da diarista que tinha aceitado. Esse repasse é manual.` : ""}`
          : `${p.servico} de ${p.quando} (${reais(p.amount)}) ficou sem diarista. O pedido foi cancelado e o valor devolvido à cliente.`,
        p.order_id,
      );
    } else {
      console.error("Reembolso automático falhou:", p.order_id, erro);
      await db.from("reembolsos_automaticos").update({ ultimo_erro: erro }).eq("order_id", p.order_id);
      // Avisa a administração só na primeira falha; o robô tenta de novo sozinho.
      if (!p.tentativas) {
        await avisarAdmins(
          "⚠️ Reembolso automático NÃO saiu",
          `${p.servico} de ${p.quando} (${reais(devolvido)}) foi cancelado ${pelaCliente ? "pela cliente" : "por falta de diarista"}, mas o Asaas recusou a devolução: ${erro}. O sistema tenta de novo a cada 10 minutos; se for falta de saldo no Asaas, coloque saldo ou devolva por Pix.`,
          p.order_id,
        );
        await db.from("notifications").insert({
          user_id: p.client_id,
          title: "Pedido cancelado: devolução a caminho",
          message: pelaCliente
            ? `Seu pedido de ${p.servico} foi cancelado e estamos devolvendo ${reais(devolvido)}. Avisamos assim que cair.`
            : `Nenhuma diarista conseguiu aceitar o seu pedido de ${p.servico} a tempo. Cancelamos o pedido e estamos devolvendo ${reais(devolvido)}. Avisamos assim que cair.`,
          type: "warning",
          read: false,
          data: { order_id: p.order_id, refund: true },
        });
      }
    }
    resultado.push({ pedido: p.order_id, reembolsado: ok, erro: erro || undefined });
  }

  return json({ conferidos: (fila ?? []).length, resultado });
});
