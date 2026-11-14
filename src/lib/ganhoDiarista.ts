type PedidoComValor = {
  total_price?: number | string | null;
  discount?: number | string | null;
  /** Comissão gravada no pedido quando a diarista foi atribuída. */
  commission_percent?: number | string | null;
};

export const COMISSAO_PADRAO = 20;

// Comissão do plano da diarista que está usando o app (Gratuito 20, PRO 15,
// ELITE/PREMIUM 10). Vale para pedidos que ainda não têm a comissão gravada,
// como os do mural.
let comissaoDoPlano = COMISSAO_PADRAO;
export function definirComissaoDoPlano(percentual: number | string | null | undefined) {
  const n = Number(percentual);
  comissaoDoPlano = Number.isFinite(n) && n >= 0 && n <= 50 ? n : COMISSAO_PADRAO;
}

/** Percentual que fica com a Já Limpo neste pedido. */
export function comissaoDoPedido(pedido: PedidoComValor | null | undefined): number {
  const gravada = pedido?.commission_percent;
  return gravada == null ? comissaoDoPlano : Number(gravada);
}
const HORAS_PARA_LIBERAR = 48;

/** Diarista recebe o preço antes do desconto menos a comissão: o cupom é pago pela Já Limpo. */
export function ganhoDiarista(pedido: PedidoComValor | null | undefined): number {
  const cheio = Number(pedido?.total_price || 0) + Number(pedido?.discount || 0);
  return cheio * (1 - comissaoDoPedido(pedido) / 100);
}

/** Mesma regra do banco: libera com a avaliação ou 48 h depois de concluído. */
export function saldoLiberado(
  pedido: { status?: string | null; completed_at?: string | null },
  agora: Date = new Date(),
): boolean {
  if (pedido.status === "rated") return true;
  if (pedido.status !== "completed" || !pedido.completed_at) return false;
  const limite = new Date(pedido.completed_at).getTime() + HORAS_PARA_LIBERAR * 3600 * 1000;
  return agora.getTime() >= limite;
}
