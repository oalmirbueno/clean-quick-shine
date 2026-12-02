import { useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { toast } from "sonner";

interface CancelOrderInput {
  orderId: string;
  reason?: string;
  penaltyAmount?: number;
  /** quanto o servidor vai devolver (vem de previa_do_cancelamento) */
  refundAmount?: number;
  /** o pedido já tinha sido pago? */
  paid?: boolean;
}

export function useCancelOrder() {
  const { user } = useAuth();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (input: CancelOrderInput) => {
      if (!user?.id) throw new Error("Usuário não autenticado");

      // Verify the order belongs to this client and can be cancelled
      const { data: order, error: orderError } = await supabase
        .from("orders")
        .select("id, client_id, status, total_price")
        .eq("id", input.orderId)
        .eq("client_id", user.id)
        .maybeSingle();

      if (orderError) {
        console.error("Error fetching order:", orderError);
        throw new Error("Erro ao buscar pedido");
      }

      if (!order) {
        throw new Error("Pedido não encontrado");
      }

      const cancellableStatuses = ["draft", "scheduled", "matching", "confirmed", "en_route", "in_progress"];
      if (!cancellableStatuses.includes(order.status || "")) {
        throw new Error("Este pedido não pode mais ser cancelado");
      }

      // Update order status to cancelled
      const { error: updateError } = await supabase
        .from("orders")
        .update({
          status: "cancelled",
          updated_at: new Date().toISOString(),
        })
        .eq("id", input.orderId)
        .eq("client_id", user.id);

      if (updateError) {
        console.error("Error cancelling order:", updateError);
        throw new Error("Erro ao cancelar pedido");
      }

      return { 
        orderId: input.orderId, 
        penaltyAmount: input.penaltyAmount || 0,
        refundAmount: input.refundAmount ?? 0,
        paid: !!input.paid,
      };
    },
    onSuccess: (data) => {
      // A devolução é feita pelo servidor (gatilho ao cancelar + robô de reembolso).
      const r = (v: number) => `R$ ${v.toFixed(2).replace(".", ",")}`;
      if (!data.paid) {
        toast.success("Pedido cancelado.");
      } else if (data.refundAmount > 0) {
        toast.success(
          `Pedido cancelado. Estamos devolvendo ${r(data.refundAmount)}${data.penaltyAmount > 0 ? ` (multa de ${r(data.penaltyAmount)})` : ""}. Você recebe um aviso quando cair.`,
          { duration: 8000 },
        );
      } else {
        toast.success("Pedido cancelado. Pelos termos, não há devolução neste horário.", { duration: 8000 });
      }
      queryClient.invalidateQueries({ queryKey: ["client_orders"] });
      queryClient.invalidateQueries({ queryKey: ["order", data.orderId] });
      queryClient.invalidateQueries({ queryKey: ["pro_orders"] });
    },
    onError: (error) => {
      console.error("Cancel error:", error);
      toast.error(error.message || "Erro ao cancelar pedido");
    },
  });
}

// A regra de cancelamento vive no banco (percentual_de_devolucao) e é a mesma dos termos.
