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

  const { data: admins } = await db.from("user_roles").select("user_id").eq("role", "admin");
  const avisarAdmins = async (title: string, message: string, orderId: string) => {
    if (!admins?.length) return;
    await db.from("notifications").insert(
      admins.map((a) => ({ user_id: a.user_id, title, message, type: "admin_order", read: false, data: { order_id: orderId } })),
    );
  };

  const resultado: Record<string, unknown>[] = [];

  // 0) Conferência: o Asaas responde "ok" ao PEDIDO de devolução, mas a saída
  //    do dinheiro pode ficar pendente ou falhar depois (por exemplo, sem saldo
  //    na conta). Só marcamos como confirmado quando o Asaas diz que devolveu.
  const conferidos: Record<string, unknown>[] = [];
  const { data: aConferir } = await db
    .from("reembolsos_automaticos")
    .select("order_id, valor, motivo, origem, asaas_resposta")
    .not("feito_em", "is", null)
    .is("confirmado_em", null)
    .gt("created_at", new Date(Date.now() - 30 * 24 * 3600 * 1000).toISOString());

  for (const c of (aConferir ?? []) as Record<string, any>[]) {
    if (c.valor != null && Number(c.valor) <= 0) continue; // nada a devolver
    const { data: pg } = await db
      .from("payments")
      .select("id, asaas_payment_id, amount, user_id")
      .eq("order_id", c.order_id)
      .not("asaas_payment_id", "is", null)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (!pg?.asaas_payment_id) continue;

    try {
      const cab = { access_token: apiKey };
      const [rp, rr] = await Promise.all([
        fetch(`${baseUrl}/payments/${pg.asaas_payment_id}`, { headers: cab }),
        fetch(`${baseUrl}/payments/${pg.asaas_payment_id}/refunds`, { headers: cab }),
      ]);
      const pay = await rp.json().catch(() => ({}));
      const ref = await rr.json().catch(() => ({}));
      const lista = (ref?.data ?? pay?.refunds ?? []) as Record<string, any>[];
      const devolvido = pay?.status === "REFUNDED" || lista.some((x) => x.status === "DONE");
      const andando = pay?.status === "REFUND_IN_PROGRESS" || pay?.status === "REFUND_REQUESTED" ||
        lista.some((x) => ["PENDING", "AWAITING_CUSTOMER_EXTERNAL_AUTHORIZATION", "AWAITING_CRITICAL_ACTION_AUTHORIZATION"].includes(x.status));
      const jaAvisou = !!c.asaas_resposta?.avisado;
      const resposta = {
        ...(c.asaas_resposta ?? {}),
        conferido: { http: rp.status, status: pay?.status ?? null, refunds: lista.map((x) => ({ status: x.status, value: x.value, dateCreated: x.dateCreated, description: x.refusalReason ?? x.description ?? null })), erros: pay?.errors ?? ref?.errors ?? null },
      };

      if (devolvido) {
        await db.from("reembolsos_automaticos")
          .update({ confirmado_em: new Date().toISOString(), conferido_em: new Date().toISOString(), asaas_resposta: resposta })
          .eq("order_id", c.order_id);
        await db.from("payments").update({ status: "refunded", asaas_status: pay?.status ?? "REFUNDED" }).eq("id", pg.id);
        await db.from("notifications").insert({
          user_id: pg.user_id,
          title: "Seu dinheiro foi devolvido 💰",
          message: `A devolução de ${reais(c.valor ?? pg.amount)} foi concluída, pelo mesmo meio do pagamento. No Pix cai em instantes; no cartão pode levar até 7 dias úteis.`,
          type: "success",
          read: false,
          data: { order_id: c.order_id, refund: true },
        });
        await avisarAdmins("Devolução concluída ✅", `O Asaas confirmou a devolução de ${reais(c.valor ?? pg.amount)} (${c.motivo}).`, c.order_id);
        conferidos.push({ pedido: c.order_id, situacao: "confirmado" });
      } else if (andando) {
        const esperaTitular = lista.some((x) => String(x.status).startsWith("AWAITING"));
        // cobra a autorização uma vez por dia enquanto estiver parada
        const ultimoAviso = c.asaas_resposta?.cobrado_em ? new Date(c.asaas_resposta.cobrado_em).getTime() : 0;
        const cobrar = esperaTitular && Date.now() - ultimoAviso > 24 * 3600 * 1000;
        await db.from("reembolsos_automaticos")
          .update({
            conferido_em: new Date().toISOString(),
            ultimo_erro: esperaTitular ? "Aguardando o titular autorizar no Asaas" : "Aguardando o Asaas concluir",
            asaas_resposta: { ...resposta, ...(cobrar ? { cobrado_em: new Date().toISOString() } : {}) },
          })
          .eq("order_id", c.order_id);
        await db.from("payments").update({ status: "refund_requested", asaas_status: pay?.status ?? null }).eq("id", pg.id);
        if (cobrar) {
          await avisarAdmins(
            "⚠️ Autorize a devolução no Asaas",
            `Há uma devolução de ${reais(c.valor ?? pg.amount)} parada no Asaas esperando o titular da conta autorizar (${c.motivo}). Entre no Asaas, abra o aviso de "evento crítico pendente" e autorize. A cliente só recebe depois disso.`,
            c.order_id,
          );
        }
        conferidos.push({ pedido: c.order_id, situacao: esperaTitular ? "aguardando o titular autorizar no Asaas" : "em andamento no Asaas", status: pay?.status });
      } else {
        // O Asaas não tem devolução registrada: volta para a fila e tenta de novo.
        await db.from("reembolsos_automaticos")
          .update({ feito_em: null, conferido_em: new Date().toISOString(), ultimo_erro: `Asaas não registrou a devolução (situação lá: ${pay?.status ?? "desconhecida"})`, asaas_resposta: { ...resposta, avisado: true } })
          .eq("order_id", c.order_id);
        await db.from("payments").update({ status: "confirmed", asaas_status: pay?.status ?? null }).eq("id", pg.id);
        if (!jaAvisou) {
          await avisarAdmins(
            "⚠️ Devolução NÃO saiu no Asaas",
            `O sistema pediu a devolução de ${reais(c.valor ?? pg.amount)} (${c.motivo}), mas o Asaas não registrou a saída do dinheiro. Estamos tentando de novo; confira o saldo da conta Asaas.`,
            c.order_id,
          );
        }
        conferidos.push({ pedido: c.order_id, situacao: "NAO devolvido: voltou para a fila", status: pay?.status });
      }
    } catch (e) {
      conferidos.push({ pedido: c.order_id, situacao: "erro ao conferir", erro: String(e) });
    }
  }

  const { data: fila, error } = await db.rpc("pedidos_para_reembolso");
  if (error) {
    console.error("Erro ao listar pedidos:", error);
    return json({ error: "Falha ao listar pedidos" }, 500);
  }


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
    let saiu = false;             // o Asaas confirmou que o dinheiro saiu
    let precisaAutorizar = false; // o Asaas está esperando o titular autorizar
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
      await db.from("reembolsos_automaticos")
        .update({ asaas_resposta: { pedido_em: new Date().toISOString(), http: r.status, status: corpo?.status ?? null, refunds: corpo?.refunds ?? null, erros: corpo?.errors ?? null } })
        .eq("order_id", p.order_id);
      if (!ok) erro = corpo?.errors?.[0]?.description || `Asaas respondeu ${r.status}`;
      if (ok) {
        const estornos = (corpo?.refunds ?? []) as Record<string, any>[];
        saiu = corpo?.status === "REFUNDED" || estornos.some((x) => x.status === "DONE");
        precisaAutorizar = estornos.some((x) => String(x.status).startsWith("AWAITING"));
        await db.from("payments")
          .update({ status: saiu ? "refunded" : "refund_requested", asaas_status: corpo?.status || null, updated_at: new Date().toISOString() })
          .eq("id", p.payment_id);
      }
    } catch (e) {
      erro = String(e);
    }

    if (ok) {
      await db.from("reembolsos_automaticos")
        .update({
          feito_em: new Date().toISOString(),
          confirmado_em: saiu ? new Date().toISOString() : null,
          ultimo_erro: saiu ? null : (precisaAutorizar ? "Aguardando o titular autorizar no Asaas" : "Aguardando o Asaas concluir"),
        })
        .eq("order_id", p.order_id);
      if (saiu) {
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
        // O Asaas aceitou o pedido, mas o dinheiro ainda não saiu.
        await db.from("notifications").insert({
          user_id: p.client_id,
          title: "Pedido cancelado: devolução em andamento",
          message: pelaCliente
            ? `Seu pedido de ${p.servico} foi cancelado e a devolução de ${reais(devolvido)} já foi solicitada. Avisamos aqui assim que o valor sair.`
            : `Nenhuma diarista conseguiu aceitar o seu pedido de ${p.servico} a tempo. Cancelamos e já solicitamos a devolução de ${reais(devolvido)}. Avisamos aqui assim que o valor sair.`,
          type: "warning",
          read: false,
          data: { order_id: p.order_id, refund: true },
        });
        await avisarAdmins(
          precisaAutorizar ? "⚠️ Autorize a devolução no Asaas" : "Devolução solicitada, aguardando o Asaas",
          precisaAutorizar
            ? `${p.servico} de ${p.quando}: a devolução de ${reais(devolvido)} foi pedida, mas o Asaas só solta o dinheiro depois que o titular da conta autorizar. Entre no Asaas, abra o aviso de "evento crítico pendente" e autorize a devolução. A cliente só recebe depois disso.`
            : `${p.servico} de ${p.quando}: a devolução de ${reais(devolvido)} foi pedida e o Asaas ainda não concluiu. O sistema confere a cada 10 minutos.`,
          p.order_id,
        );
      }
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

  return json({ conferidos: (fila ?? []).length, resultado, conferencia: conferidos });
});
