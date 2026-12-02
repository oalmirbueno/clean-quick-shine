import { useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { PrimaryButton } from "@/components/ui/PrimaryButton";
import { ConfirmModal } from "@/components/ui/ConfirmModal";
import { ChevronLeft, AlertTriangle, Clock, DollarSign, Loader2, CheckCircle2 } from "lucide-react";
import { useOrder } from "@/hooks/useOrders";
import { useCancelOrder } from "@/hooks/useCancelOrder";
import { supabase } from "@/integrations/supabase/client";
import { cn, parseLocalDate } from "@/lib/utils";
import { format } from "date-fns";
import { ptBR } from "date-fns/locale";

/** O que o servidor vai fazer com o dinheiro se a cliente cancelar agora. */
type Previa = { pago: number; percentual: number; devolve: number; multa: number; tem_diarista: boolean };

const reais = (v: number) => `R$ ${Number(v).toFixed(2).replace(".", ",")}`;

export default function ClientCancel() {
  const navigate = useNavigate();
  const { id } = useParams();
  const { data: order, isLoading } = useOrder(id || null);
  const cancelOrder = useCancelOrder();
  const [showConfirm, setShowConfirm] = useState(false);

  // A conta é feita no servidor (mesma regra dos termos), para a tela nunca
  // prometer uma devolução diferente da que acontece.
  const { data: previa, isLoading: carregandoPrevia } = useQuery({
    queryKey: ["previa_cancelamento", id],
    enabled: !!id,
    queryFn: async (): Promise<Previa | null> => {
      const { data } = await supabase.rpc("previa_do_cancelamento" as never, { p_order_id: id } as never);
      return (data as unknown as Previa) ?? null;
    },
  });

  const handleCancel = async () => {
    if (!id) return;
    cancelOrder.mutate(
      { orderId: id, penaltyAmount: previa?.multa ?? 0, refundAmount: previa?.devolve ?? 0, paid: (previa?.pago ?? 0) > 0 },
      {
        onSuccess: () => {
          setShowConfirm(false);
          navigate("/client/orders");
        },
      },
    );
  };

  const formatDate = (dateStr: string) => {
    try {
      return format(parseLocalDate(dateStr), "EEEE, dd 'de' MMMM", { locale: ptBR });
    } catch {
      return dateStr;
    }
  };

  const Topo = () => (
    <header className="bg-background/80 backdrop-blur-md border-b border-border/50 px-4 py-3 z-10">
      <div className="flex items-center gap-3">
        <button
          onClick={() => navigate(-1)}
          className="size-10 rounded-full flex items-center justify-center hover:bg-accent transition-colors"
          aria-label="Voltar"
        >
          <ChevronLeft className="w-5 h-5 text-foreground" />
        </button>
        <h1 className="text-base font-semibold text-foreground">Cancelar pedido</h1>
      </div>
    </header>
  );

  if (isLoading || carregandoPrevia) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <Loader2 className="w-8 h-8 animate-spin text-primary" />
      </div>
    );
  }

  const podeCancelar =
    !!order && ["draft", "scheduled", "matching", "confirmed", "en_route", "in_progress"].includes(order.status || "");

  if (!order || !podeCancelar) {
    return (
      <div className="h-full bg-background flex flex-col safe-top">
        <Topo />
        <main className="flex-1 flex flex-col items-center justify-center p-6 text-center">
          <AlertTriangle className="w-12 h-12 text-muted-foreground mb-4" />
          <p className="text-foreground font-medium mb-2">
            {order?.status === "cancelled" ? "Este pedido já foi cancelado" : "Este pedido não pode mais ser cancelado"}
          </p>
          <p className="text-sm text-muted-foreground">
            {order?.status === "cancelled"
              ? "Não precisa fazer mais nada."
              : "O serviço já foi concluído. Se algo não saiu como combinado, fale com o suporte."}
          </p>
          <PrimaryButton onClick={() => navigate("/client/orders")} className="mt-6">
            Voltar aos pedidos
          </PrimaryButton>
        </main>
      </div>
    );
  }

  const pago = previa?.pago ?? 0;
  const naoPago = pago <= 0;
  const devolve = previa?.devolve ?? 0;
  const multa = previa?.multa ?? 0;
  const semMulta = naoPago || multa <= 0;

  const titulo = naoPago
    ? "Este pedido ainda não foi pago"
    : semMulta
    ? "Cancelamento sem custo"
    : devolve > 0
    ? "Cancelamento com multa"
    : "Cancelamento sem devolução";

  const explicacao = naoPago
    ? "Você não pagou nada, então é só cancelar. Ele some da sua lista."
    : semMulta
    ? previa?.tem_diarista
      ? `Faltam mais de 3 horas para o serviço. Você recebe de volta os ${reais(pago)} que pagou.`
      : `Nenhuma diarista aceitou ainda. Você recebe de volta os ${reais(pago)} que pagou.`
    : devolve > 0
    ? `Faltam menos de 3 horas e a diarista já se organizou para ir. Fica uma multa de ${reais(multa)} e você recebe ${reais(devolve)} de volta.`
    : "Falta menos de 1 hora, ou a diarista já está a caminho. Pelos termos, o valor fica para ela e não há devolução.";

  return (
    <div className="h-full bg-background flex flex-col safe-top">
      <Topo />

      <main className="flex-1 overflow-y-auto p-4 space-y-3 animate-fade-in">
        <div className={cn("p-5 rounded-2xl border", semMulta ? "bg-primary/5 border-primary/20" : "bg-warning/5 border-warning/25")}>
          <div className="flex items-start gap-3">
            <div className={cn("size-11 rounded-full flex items-center justify-center shrink-0", semMulta ? "bg-primary/15" : "bg-warning/15")}>
              {semMulta ? <CheckCircle2 className="w-5 h-5 text-primary" /> : <AlertTriangle className="w-5 h-5 text-warning" />}
            </div>
            <div className="flex-1 min-w-0">
              <p className="font-semibold text-foreground">{titulo}</p>
              <p className="text-sm text-muted-foreground mt-1 leading-relaxed">{explicacao}</p>
            </div>
          </div>
        </div>

        <div className="bg-card rounded-2xl border border-border/60 shadow-sm p-4">
          <h3 className="text-sm font-semibold text-foreground mb-3">Resumo do pedido</h3>
          <div className="space-y-2.5 text-sm">
            <div className="flex justify-between gap-3">
              <span className="text-muted-foreground">Serviço</span>
              <span className="text-foreground font-medium text-right">{order.service?.name || "Serviço"}</span>
            </div>
            <div className="flex justify-between gap-3">
              <span className="text-muted-foreground">Data</span>
              <span className="text-foreground text-right first-letter:uppercase">
                {formatDate(order.scheduled_date)} · {order.scheduled_time.slice(0, 5)}
              </span>
            </div>
            <div className="flex justify-between gap-3 pt-2.5 border-t border-border/50">
              <span className="text-muted-foreground">{naoPago ? "Valor do pedido" : "Valor pago"}</span>
              <span className="text-foreground font-semibold">{reais(naoPago ? Number(order.total_price) : pago)}</span>
            </div>
          </div>
        </div>

        {!naoPago && (
          <div className="bg-card rounded-2xl border border-border/60 shadow-sm p-4">
            <div className="flex items-center gap-2 mb-3">
              <DollarSign className="w-4 h-4 text-primary" />
              <h3 className="text-sm font-semibold text-foreground">O que acontece com o dinheiro</h3>
            </div>
            <div className="space-y-2.5 text-sm">
              {multa > 0 && (
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Multa</span>
                  <span className="text-destructive font-medium">−{reais(multa)}</span>
                </div>
              )}
              <div className={cn("flex justify-between", multa > 0 && "pt-2.5 border-t border-border/50")}>
                <span className="text-foreground font-medium">Você recebe de volta</span>
                <span className="text-primary font-bold text-base">{reais(devolve)}</span>
              </div>
              {devolve > 0 && (
                <p className="flex items-start gap-1.5 text-xs text-muted-foreground pt-1">
                  <Clock className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                  A devolução sai sozinha, pelo mesmo meio do pagamento. No Pix cai em alguns minutos; no cartão pode levar até 7 dias úteis.
                </p>
              )}
            </div>
          </div>
        )}

        <div className="bg-accent/60 rounded-2xl p-4">
          <h4 className="text-xs font-semibold text-foreground uppercase tracking-wide mb-1.5">Regra de cancelamento</h4>
          <ul className="text-xs text-muted-foreground leading-relaxed space-y-1">
            <li>• Antes de uma diarista aceitar: devolução total.</li>
            <li>• Com 3 horas ou mais de antecedência: devolução total.</li>
            <li>• Entre 1 e 3 horas antes: multa de 20%.</li>
            <li>• Menos de 1 hora antes, ou com a diarista a caminho: sem devolução.</li>
          </ul>
        </div>
      </main>

      <div className="p-4 bg-card/95 backdrop-blur-md border-t border-border/60 safe-bottom space-y-2">
        <PrimaryButton fullWidth onClick={() => setShowConfirm(true)} className="bg-destructive hover:bg-destructive/90">
          {naoPago ? "Cancelar este pedido" : "Confirmar cancelamento"}
        </PrimaryButton>
        <button
          onClick={() => navigate(-1)}
          className="w-full py-3 text-sm font-medium text-muted-foreground hover:text-foreground transition-colors"
        >
          Voltar sem cancelar
        </button>
      </div>

      <ConfirmModal
        isOpen={showConfirm}
        onClose={() => setShowConfirm(false)}
        onConfirm={handleCancel}
        title="Cancelar pedido?"
        description={
          naoPago
            ? "O pedido some da sua lista. Você não pagou nada."
            : devolve > 0
            ? `Você recebe ${reais(devolve)} de volta${multa > 0 ? `, com multa de ${reais(multa)}` : ""}.`
            : "Pelos termos, não há devolução neste momento."
        }
        confirmText="Sim, cancelar"
        variant="danger"
        loading={cancelOrder.isPending}
      />
    </div>
  );
}
