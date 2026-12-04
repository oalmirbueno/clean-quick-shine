-- 04/12/2026: a devolução só conta como feita quando o Asaas confirma.
-- Antes o robô marcava "devolvido" só porque o Asaas respondeu OK ao pedido,
-- sem conferir se o dinheiro saiu.
ALTER TABLE public.reembolsos_automaticos ADD COLUMN IF NOT EXISTS asaas_resposta jsonb;
ALTER TABLE public.reembolsos_automaticos ADD COLUMN IF NOT EXISTS conferido_em timestamptz;
ALTER TABLE public.reembolsos_automaticos ADD COLUMN IF NOT EXISTS confirmado_em timestamptz;  -- Asaas confirmou a saída do dinheiro
