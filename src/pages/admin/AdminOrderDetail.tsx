import { useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { AdminLayout } from "@/components/admin/AdminLayout";
import { StatusBadge } from "@/components/ui/StatusBadge";
import { MoneyBreakdown } from "@/components/ui/MoneyBreakdown";
import { PrimaryButton } from "@/components/ui/PrimaryButton";
import { ConfirmModal } from "@/components/ui/ConfirmModal";
import { ChevronLeft, User, Calendar, MapPin, Tag, AlertTriangle, Loader2, RefreshCw, Download } from "lucide-react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { downloadRefundReceipt, buildProtocol } from "@/lib/refundReceipt";

interface OrderAction {
  targetStatus: string;
  label: string;
  description: string;
  variant: "primary" | "outline";
  destructive?: boolean;
}

function extractRefundReason(notes: string | null | undefined): string | undefined {
  if (!notes) return undefined;
  const m = notes.match(/\[ESTORNO (?:ADMIN|MANUAL)\]\s*(.+)$/s);
  return m ? m[1].trim() : undefined;
}

function isManualRefund(notes: string | null | undefined): boolean {
  return !!notes && /\[ESTORNO MANUAL\]/.test(notes);
}

function formatMethod(method: string | null | undefined): string | null {
  if (!method) return null;
  const map: Record<string, string> = { PIX: "PIX", CREDIT_CARD: "Cartão de crédito", BOLETO: "Boleto" };
  return map[method.toUpperCase()] || method;
}

const getAvailableActions = (status: string | null): OrderAction[] => {
  const actions: OrderAction[] = [];

  if (status === "completed" || status === "rated") {
    actions.push({
      targetStatus: "in_review",
      label: "⚠️ Colocar em Análise",
      description: "Bloqueia o saldo da diarista. Use em caso de reclamação ou disputa. O valor fica indisponível para saque até resolução.",
      variant: "outline",
      destructive: true,
    });
  }

  if (status === "completed" || status === "in_review") {
    actions.push({
      targetStatus: "rated",
      label: "✅ Liberar Saldo",
      description: "Marca como avaliado e libera o valor da diarista para saque pela diarista. Use para liberar manualmente sem avaliação do cliente.",
      variant: "primary",
    });
  }

  if (status === "rated") {
    actions.push({
      targetStatus: "paid_out",
      label: "💰 Dar Baixa (Pago)",
      description: "Registra que o pagamento foi concluído. O valor sai definitivamente do saldo da diarista. Ação irreversível.",
      variant: "primary",
    });
  }

  return actions;
};

export default function AdminOrderDetail() {
  const navigate = useNavigate();
  const { id } = useParams();
  const queryClient = useQueryClient();
  const [confirmAction, setConfirmAction] = useState<OrderAction | null>(null);
  const [refundOpen, setRefundOpen] = useState(false);
  const [refundReason, setRefundReason] = useState("");
  const [refundManual, setRefundManual] = useState(false);

  const updateOrderStatus = useMutation({
    mutationFn: async (newStatus: string) => {
      const updates: any = { status: newStatus, updated_at: new Date().toISOString() };
      if (newStatus === "paid_out") updates.completed_at = updates.completed_at || new Date().toISOString();
      const { error } = await supabase.from("orders").update(updates).eq("id", id!);
      if (error) throw error;
    },
    onSuccess: (_, newStatus) => {
      const msgs: Record<string, string> = {
        in_review: "Pedido em análise — saldo bloqueado",
        rated: "Saldo liberado para saque da diarista",
        paid_out: "Pedido marcado como pago — baixa registrada",
      };
      toast.success(msgs[newStatus] || `Status atualizado para ${newStatus}`);
      setConfirmAction(null);
      queryClient.invalidateQueries({ queryKey: ["admin_order_detail", id] });
      queryClient.invalidateQueries({ queryKey: ["admin_orders"] });
    },
    onError: () => {
      toast.error("Erro ao atualizar pedido");
      setConfirmAction(null);
    },
  });

  const refundOrder = useMutation({
    mutationFn: async ({ reason, manual }: { reason: string; manual: boolean }) => {
      const { data, error } = await supabase.functions.invoke("refund-payment", {
        body: { orderId: id, reason, description: reason, manual },
      });
      if (error) {
        let msg = error.message || "Erro ao processar estorno";
        try {
          const ctx: any = (error as any).context;
          if (ctx && typeof ctx.json === "function") {
            const body = await ctx.json();
            if (body?.error) msg = body.error;
          } else if ((data as any)?.error) {
            msg = (data as any).error;
          }
        } catch { /* ignore */ }
        throw new Error(msg);
      }
      if ((data as any)?.error) throw new Error((data as any).error);
      return data;
    },
    onSuccess: (data: any) => {
      toast.success(data?.message || "Estorno processado com sucesso");
      setRefundOpen(false);
      setRefundReason("");
      setRefundManual(false);
      queryClient.invalidateQueries({ queryKey: ["admin_order_detail", id] });
      queryClient.invalidateQueries({ queryKey: ["admin_order_payment", id] });
      queryClient.invalidateQueries({ queryKey: ["admin_orders"] });
      queryClient.invalidateQueries({ queryKey: ["admin_all_orders"] });
    },
    onError: (err: any) => {
      toast.error(err?.message || "Erro ao processar estorno", { duration: 8000 });
    },
  });

  const { data: order, isLoading } = useQuery({
    queryKey: ["admin_order_detail", id],
    queryFn: async () => {
      const { data } = await supabase
        .from("orders")
        .select("*, services(name), addresses(street, number, neighborhood, city, state)")
        .eq("id", id!)
        .single();
      if (!data) return null;
      const { data: clientProfile } = await supabase.from("profiles").select("full_name, cpf").eq("user_id", data.client_id).single();
      let proName = null;
      if (data.pro_id) {
        const { data: proProfile } = await supabase.from("profiles").select("full_name").eq("user_id", data.pro_id).single();
        proName = proProfile?.full_name;
      }
      return {
        ...data,
        clientName: clientProfile?.full_name || "Cliente",
        clientCpf: clientProfile?.cpf || null,
        proName,
        serviceName: (data as any).services?.name || "Serviço",
        address: `${(data as any).addresses?.street}, ${(data as any).addresses?.number}`,
        city: `${(data as any).addresses?.neighborhood} - ${(data as any).addresses?.city}`,
      };
    },
    enabled: !!id,
  });

  const { data: payment } = useQuery({
    queryKey: ["admin_order_payment", id],
    queryFn: async () => {
      const { data } = await supabase
        .from("payments")
        .select("*")
        .eq("order_id", id!)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      return data;
    },
    enabled: !!id,
  });

  const handleDownloadReceipt = async () => {
    if (!order || !payment) return;
    try {
      const refundDate = payment.updated_at ? new Date(payment.updated_at) : new Date();
      await downloadRefundReceipt({
        orderId: order.id,
        protocol: buildProtocol(order.id, refundDate),
        refundDate,
        clientName: order.clientName,
        clientCpf: order.clientCpf,
        serviceName: order.serviceName,
        scheduledDate: `${order.scheduled_date} às ${order.scheduled_time}`,
        amount: Number(order.total_price),
        reason: extractRefundReason(order.notes),
        asaasTransactionId: payment.asaas_payment_id,
        paymentMethod: formatMethod(payment.method),
      });
      toast.success("Comprovante baixado");
    } catch (err: any) {
      toast.error("Erro ao gerar comprovante");
    }
  };

  if (isLoading) {
    return (
      <AdminLayout>
        <div className="flex items-center justify-center py-16">
          <Loader2 className="w-6 h-6 animate-spin text-muted-foreground" />
        </div>
      </AdminLayout>
    );
  }

  if (!order) {
    return (
      <AdminLayout>
        <div className="flex items-center justify-center py-16">
          <p className="text-muted-foreground">Pedido não encontrado</p>
        </div>
      </AdminLayout>
    );
  }

  const taxa = Number((order as any).commission_percent ?? 20);
  const cheio = Number(order.total_price) + Number(order.discount || 0);
  const proEarning = cheio * (1 - taxa / 100);
  const commission = Number(order.total_price) - proEarning;
  const breakdownItems = [
    { label: "Subtotal", value: order.base_price },
    ...(order.discount && order.discount > 0 ? [{ label: "Desconto", value: order.discount, negative: true }] : []),
    ...(order.zone_fee && order.zone_fee > 0 ? [{ label: "Taxa de zona", value: order.zone_fee }] : []),
    { label: `Comissão (${taxa}%${order.discount && order.discount > 0 ? ", menos o cupom" : ""})`, value: commission, highlight: true },
  ];

  const actions = getAvailableActions(order.status);

  return (
    <AdminLayout>
      {/* Header */}
      <div className="flex items-center gap-4">
        <button onClick={() => navigate(-1)} className="w-10 h-10 rounded-xl bg-card border border-border/60 flex items-center justify-center hover:bg-muted transition-colors shrink-0">
          <ChevronLeft className="w-5 h-5" />
        </button>
        <div className="flex-1 min-w-0">
          <h1 className="text-xl font-bold text-foreground">Pedido #{order.id.slice(0, 8)}</h1>
          <p className="text-sm text-muted-foreground">Criado em {new Date(order.created_at).toLocaleDateString("pt-BR")}</p>
        </div>
        <StatusBadge status={order.status || "draft"} />
      </div>

      <div className="grid lg:grid-cols-2 gap-5">
        <div className="space-y-5">
          {/* Order Info */}
          <div className="bg-card rounded-2xl border border-border/60 p-5 shadow-sm">
            <h3 className="font-bold text-foreground mb-4 text-sm uppercase tracking-wide text-muted-foreground">Informações do pedido</h3>
            <div className="space-y-4">
              {[
                { icon: User, label: "Cliente", value: order.clientName },
                ...(order.proName ? [{ icon: User, label: "Diarista", value: order.proName }] : []),
                { icon: Calendar, label: "Data e horário", value: `${order.scheduled_date} às ${order.scheduled_time}` },
                { icon: MapPin, label: "Endereço", value: order.address, sub: order.city },
                { icon: Tag, label: "Serviço", value: order.serviceName },
              ].map((item: any, i) => (
                <div key={i} className="flex items-start gap-3">
                  <div className="w-9 h-9 rounded-lg bg-muted/50 flex items-center justify-center shrink-0 mt-0.5">
                    <item.icon className="w-4 h-4 text-muted-foreground" />
                  </div>
                  <div>
                    <p className="text-xs text-muted-foreground">{item.label}</p>
                    <p className="font-medium text-foreground text-sm">{item.value}</p>
                    {item.sub && <p className="text-xs text-muted-foreground">{item.sub}</p>}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Order Actions */}
          <div className="bg-card rounded-2xl border border-border/60 p-5 shadow-sm">
            <h3 className="font-bold text-sm uppercase tracking-wide text-muted-foreground mb-4">Ações do pedido</h3>
            {actions.length > 0 ? (
              <div className="space-y-3">
                {actions.map((action) => (
                  <div key={action.targetStatus} className="p-3 rounded-xl bg-muted/30 border border-border/40">
                    <PrimaryButton
                      fullWidth
                      variant={action.variant}
                      onClick={() => setConfirmAction(action)}
                      loading={updateOrderStatus.isPending}
                    >
                      {action.label}
                    </PrimaryButton>
                    <p className="text-xs text-muted-foreground mt-2 leading-relaxed">{action.description}</p>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-sm text-muted-foreground text-center py-4">
                Nenhuma ação disponível para o status atual.
              </p>
            )}

            {order.status === "paid_out" && (
              <div className="mt-4 p-4 bg-success/10 rounded-xl text-center border border-success/20">
                <p className="text-sm font-semibold text-success">✓ Pedido finalizado e pago</p>
              </div>
            )}

            {order.status === "in_review" && (
              <div className="mt-4 p-4 bg-warning/10 rounded-xl flex items-start gap-2 border border-warning/20">
                <AlertTriangle className="w-4 h-4 text-warning mt-0.5 shrink-0" />
                <p className="text-xs text-warning leading-relaxed">Saldo da diarista está bloqueado enquanto o pedido estiver em análise.</p>
              </div>
            )}
          </div>

          {/* Refund Section */}
          {payment?.status === "refunded" || (order.status === "cancelled" && extractRefundReason(order.notes)) ? (
            <div className="bg-card rounded-2xl border border-success/30 p-5 shadow-sm">
              <h3 className="font-bold text-sm uppercase tracking-wide text-success mb-2 flex items-center gap-2">
                <RefreshCw className="w-4 h-4" /> Estorno processado
              </h3>
              <p className="text-xs text-muted-foreground mb-4 leading-relaxed">
                Este pedido foi estornado ao cliente. O comprovante oficial está disponível para download.
              </p>
              <button
                onClick={handleDownloadReceipt}
                className="w-full py-3 px-4 rounded-xl font-semibold bg-success text-success-foreground hover:bg-success/90 transition-colors flex items-center justify-center gap-2"
              >
                <Download className="w-4 h-4" />
                Baixar comprovante (PDF)
              </button>
            </div>
          ) : order.status !== "cancelled" && order.status !== "paid_out" ? (
            <div className="bg-card rounded-2xl border border-destructive/30 p-5 shadow-sm space-y-4">
              <div>
                <h3 className="font-bold text-sm uppercase tracking-wide text-destructive mb-2 flex items-center gap-2">
                  <RefreshCw className="w-4 h-4" /> Estorno ao cliente
                </h3>
                <p className="text-xs text-muted-foreground leading-relaxed">
                  Reembolso integral de <strong className="text-foreground">R$ {Number(order.total_price).toFixed(2).replace(".", ",")}</strong>. Escolha o método abaixo. Não pode ser desfeito.
                </p>
              </div>

              <div className="space-y-3">
                <div>
                  <button
                    onClick={() => { setRefundManual(false); setRefundOpen(true); }}
                    disabled={refundOrder.isPending}
                    className="w-full py-3 px-4 rounded-xl font-semibold bg-destructive text-destructive-foreground hover:bg-destructive/90 transition-colors disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2"
                  >
                    <RefreshCw className="w-4 h-4" />
                    Estornar via Asaas (automático)
                  </button>
                  <p className="text-[11px] text-muted-foreground mt-1.5 leading-relaxed">
                    Requer saldo disponível na conta Asaas. Cliente recebe em até 7 dias úteis.
                  </p>
                </div>

                <div>
                  <button
                    onClick={() => { setRefundManual(true); setRefundOpen(true); }}
                    disabled={refundOrder.isPending}
                    className="w-full py-3 px-4 rounded-xl font-semibold border-2 border-destructive/40 text-destructive hover:bg-destructive/5 transition-colors disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2"
                  >
                    <Download className="w-4 h-4" />
                    Marcar como estornado manualmente
                  </button>
                  <p className="text-[11px] text-muted-foreground mt-1.5 leading-relaxed">
                    Use quando o PIX já foi enviado direto ao cliente (ou quando a transferência manual está pendente no Asaas). Cancela o pedido, gera comprovante e notifica o cliente — sem chamar a API.
                  </p>
                </div>
              </div>
            </div>
          ) : null}
        </div>

        {/* Financial */}
        <div className="bg-card rounded-2xl border border-border/60 p-5 shadow-sm h-fit">
          <h3 className="font-bold text-sm uppercase tracking-wide text-muted-foreground mb-4">Detalhes financeiros</h3>
          <MoneyBreakdown items={breakdownItems} total={order.total_price} totalLabel="Total cobrado" />
          <div className="mt-6 pt-4 border-t border-border/60">
            <div className="flex items-center justify-between p-3 bg-success/5 rounded-xl border border-success/15">
              <span className="text-sm text-muted-foreground">Valor para diarista (80%)</span>
              <span className="text-lg font-bold text-success">R$ {proEarning.toFixed(2).replace(".", ",")}</span>
            </div>
          </div>
        </div>
      </div>

      {/* Confirmation Modal */}
      {confirmAction && (
        <ConfirmModal
          isOpen={!!confirmAction}
          onClose={() => setConfirmAction(null)}
          onConfirm={() => updateOrderStatus.mutate(confirmAction.targetStatus)}
          title={confirmAction.label.replace(/[⚠️✅💰]\s?/g, "")}
          description={confirmAction.description}
          confirmText="Confirmar"
          loading={updateOrderStatus.isPending}
        />
      )}

      {/* Refund Modal with reason */}
      {refundOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-background/80 backdrop-blur-sm" onClick={() => !refundOrder.isPending && setRefundOpen(false)} />
          <div className="relative bg-card rounded-2xl border border-border p-6 w-full max-w-md shadow-xl animate-scale-in">
            <div className="flex items-start gap-3 mb-4">
              <div className="w-10 h-10 rounded-full bg-destructive/10 flex items-center justify-center shrink-0">
                <RefreshCw className="w-5 h-5 text-destructive" />
              </div>
              <div>
                <h3 className="text-lg font-bold text-foreground">
                  {refundManual ? "Confirmar estorno manual" : "Confirmar estorno ao cliente"}
                </h3>
                <p className="text-sm text-muted-foreground mt-1">
                  {refundManual
                    ? `R$ ${Number(order.total_price).toFixed(2).replace(".", ",")} — confirme apenas se o PIX já foi enviado ao cliente ou está pendente no Asaas.`
                    : `R$ ${Number(order.total_price).toFixed(2).replace(".", ",")} serão devolvidos via Asaas em até 7 dias úteis.`}
                </p>
              </div>
            </div>

            <label className="text-sm font-medium text-foreground block mb-2">Motivo do estorno *</label>
            <textarea
              value={refundReason}
              onChange={(e) => setRefundReason(e.target.value)}
              placeholder={refundManual ? "Ex: PIX enviado manualmente — diarista não compareceu" : "Ex: Diarista confirmou mas não compareceu ao serviço"}
              rows={3}
              className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm focus:outline-none focus:ring-2 focus:ring-primary"
              disabled={refundOrder.isPending}
            />

            <div className="flex gap-3 mt-6">
              <PrimaryButton variant="outline" fullWidth onClick={() => setRefundOpen(false)} disabled={refundOrder.isPending}>
                Cancelar
              </PrimaryButton>
              <button
                onClick={() => refundOrder.mutate({ reason: refundReason.trim(), manual: refundManual })}
                disabled={refundOrder.isPending || refundReason.trim().length < 5}
                className="flex-1 py-3 px-4 rounded-lg font-semibold bg-destructive text-destructive-foreground hover:bg-destructive/90 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {refundOrder.isPending ? "Processando..." : refundManual ? "Confirmar manual" : "Confirmar estorno"}
              </button>
            </div>
          </div>
        </div>
      )}
    </AdminLayout>
  );
}
