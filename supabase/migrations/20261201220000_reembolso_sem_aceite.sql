-- 01/12/2026 (Almir autorizou): pedido pago que ninguém aceitou é cancelado e
-- reembolsado sozinho depois de 24 horas, ou quando chega a hora marcada do
-- serviço sem diarista (o que vier primeiro).
-- Pode rodar de novo sem efeito colateral.

CREATE TABLE IF NOT EXISTS public.reembolsos_automaticos (
  order_id uuid PRIMARY KEY REFERENCES public.orders(id) ON DELETE CASCADE,
  motivo text NOT NULL,
  tentativas integer NOT NULL DEFAULT 0,
  ultima_tentativa_em timestamptz,
  ultimo_erro text,
  feito_em timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.reembolsos_automaticos ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Admins veem reembolsos automaticos" ON public.reembolsos_automaticos;
CREATE POLICY "Admins veem reembolsos automaticos" ON public.reembolsos_automaticos
  FOR SELECT USING (public.is_admin(auth.uid()));

-- Fila do robô. Só o servidor chama.
CREATE OR REPLACE FUNCTION public.pedidos_para_reembolso()
RETURNS TABLE (
  order_id uuid, client_id uuid, notes text, servico text, quando text,
  payment_id uuid, asaas_payment_id text, amount numeric,
  motivo text, ja_cancelado boolean, tentativas integer
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $$
  WITH pago AS (
    SELECT DISTINCT ON (p.order_id) p.*
    FROM public.payments p
    WHERE p.status = 'confirmed' AND p.asaas_payment_id IS NOT NULL
    ORDER BY p.order_id, p.created_at DESC
  )
  -- a) ainda no mural e venceu o prazo
  SELECT o.id, o.client_id, o.notes, COALESCE(s.name, 'limpeza'),
         TO_CHAR(o.scheduled_date, 'DD/MM') || ' às ' || TO_CHAR(o.scheduled_time, 'HH24:MI'),
         pg.id, pg.asaas_payment_id, pg.amount,
         CASE WHEN (o.scheduled_date + o.scheduled_time) AT TIME ZONE 'America/Sao_Paulo' <= now()
              THEN 'chegou a hora marcada sem diarista'
              ELSE 'nenhuma diarista aceitou em 24 horas' END,
         false, 0
  FROM public.orders o
  JOIN pago pg ON pg.order_id = o.id
  LEFT JOIN public.services s ON s.id = o.service_id
  WHERE o.pro_id IS NULL
    AND o.status IN ('scheduled', 'matching')
    AND NOT public.conta_e_de_teste(o.client_id)
    AND (pg.updated_at <= now() - interval '24 hours'
         OR (o.scheduled_date + o.scheduled_time) AT TIME ZONE 'America/Sao_Paulo' <= now())
  UNION ALL
  -- b) já cancelado pelo robô, mas o Asaas recusou a devolução: tenta de novo
  SELECT o.id, o.client_id, o.notes, COALESCE(s.name, 'limpeza'),
         TO_CHAR(o.scheduled_date, 'DD/MM') || ' às ' || TO_CHAR(o.scheduled_time, 'HH24:MI'),
         pg.id, pg.asaas_payment_id, pg.amount, r.motivo, true, r.tentativas
  FROM public.reembolsos_automaticos r
  JOIN public.orders o ON o.id = r.order_id
  JOIN pago pg ON pg.order_id = o.id
  LEFT JOIN public.services s ON s.id = o.service_id
  WHERE r.feito_em IS NULL AND o.status = 'cancelled' AND r.tentativas < 30
$$;
REVOKE ALL ON FUNCTION public.pedidos_para_reembolso() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pedidos_para_reembolso() TO service_role;

-- Agendador: a cada 10 minutos chama a função do servidor.
CREATE EXTENSION IF NOT EXISTS pg_cron;
DO $$
BEGIN
  PERFORM cron.unschedule('jalimpo-reembolso-sem-aceite');
EXCEPTION WHEN OTHERS THEN NULL;
END $$;
SELECT cron.schedule(
  'jalimpo-reembolso-sem-aceite',
  '*/10 * * * *',
  $cron$ SELECT net.http_post(
    url := 'https://grqwwpxpmcwailkxbbbj.supabase.co/functions/v1/reembolso-sem-aceite',
    body := '{}'::jsonb,
    headers := '{"Content-Type": "application/json"}'::jsonb
  ) $cron$
);
