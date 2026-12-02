-- 02/12/2026: cancelamento de verdade.
-- 1) Cliente cancelou pedido PAGO: o dinheiro volta sozinho, pela regra dos
--    termos. Antes o app só mudava o status e dizia "reembolso em 7 dias",
--    mas nada devolvia.
-- 2) Pedido que não foi aceito por ninguém não guarda nome de diarista
--    (a versão antiga reservava uma antes do pagamento e a cliente via o nome
--    como se ela tivesse aceitado, até em pedido cancelado).
-- 3) Pedido não pago some sozinho depois de 48 horas ou quando o dia passa.
-- Pode rodar de novo sem efeito colateral.

ALTER TABLE public.reembolsos_automaticos ADD COLUMN IF NOT EXISTS origem text NOT NULL DEFAULT 'sem_aceite';
ALTER TABLE public.reembolsos_automaticos ADD COLUMN IF NOT EXISTS valor numeric;          -- quanto devolver (nulo = tudo)
ALTER TABLE public.reembolsos_automaticos ADD COLUMN IF NOT EXISTS multa numeric NOT NULL DEFAULT 0;
ALTER TABLE public.reembolsos_automaticos ADD COLUMN IF NOT EXISTS diarista_id uuid;       -- quem tinha aceitado, se alguém

-- Regra dos termos (Política de Cancelamento, seção 3):
--   sem diarista ainda ............ devolve 100%
--   3 horas ou mais de antecedência  devolve 100%
--   entre 1 e 3 horas ............. multa de 20%, devolve 80%
--   menos de 1 hora ou já iniciado . não devolve
CREATE OR REPLACE FUNCTION public.percentual_de_devolucao(p_order public.orders)
RETURNS numeric LANGUAGE plpgsql STABLE
AS $function$
DECLARE
  v_horas numeric;
BEGIN
  IF p_order.pro_id IS NULL OR p_order.status IN ('draft', 'scheduled', 'matching') THEN
    RETURN 100;
  END IF;
  IF p_order.status IN ('en_route', 'in_progress') THEN
    RETURN 0;
  END IF;
  v_horas := EXTRACT(EPOCH FROM (((p_order.scheduled_date + p_order.scheduled_time) AT TIME ZONE 'America/Sao_Paulo') - now())) / 3600.0;
  IF v_horas >= 3 THEN RETURN 100; END IF;
  IF v_horas >= 1 THEN RETURN 80; END IF;
  RETURN 0;
END;
$function$;

-- O app consulta isto para mostrar à cliente, antes de cancelar, exatamente o
-- que o servidor vai fazer.
CREATE OR REPLACE FUNCTION public.previa_do_cancelamento(p_order_id uuid)
RETURNS json LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE
  o public.orders;
  v_pago numeric;
  v_pct numeric;
BEGIN
  SELECT * INTO o FROM public.orders WHERE id = p_order_id AND (client_id = auth.uid() OR public.is_admin(auth.uid()));
  IF o.id IS NULL THEN RETURN NULL; END IF;
  SELECT amount INTO v_pago FROM public.payments
    WHERE order_id = o.id AND status = 'confirmed' ORDER BY created_at DESC LIMIT 1;
  v_pct := public.percentual_de_devolucao(o);
  RETURN json_build_object(
    'pago', COALESCE(v_pago, 0),
    'percentual', v_pct,
    'devolve', ROUND(COALESCE(v_pago, 0) * v_pct / 100.0, 2),
    'multa', ROUND(COALESCE(v_pago, 0) * (100 - v_pct) / 100.0, 2),
    'tem_diarista', o.pro_id IS NOT NULL AND o.status NOT IN ('draft', 'scheduled', 'matching')
  );
END;
$function$;
GRANT EXECUTE ON FUNCTION public.previa_do_cancelamento(uuid) TO authenticated;

-- Quando o pedido é cancelado: põe a devolução na fila e limpa a diarista
-- de quem nunca aceitou.
CREATE OR REPLACE FUNCTION public.ao_cancelar_pedido()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE
  v_pago numeric;
  v_pct numeric;
  v_devolve numeric;
BEGIN
  IF NEW.status <> 'cancelled' OR OLD.status = 'cancelled' THEN
    RETURN NEW;
  END IF;

  -- quem tinha aceitado de verdade (pedido já estava confirmado em diante)
  IF OLD.status IN ('draft', 'scheduled', 'matching') THEN
    NEW.pro_id := NULL;
  END IF;

  SELECT amount INTO v_pago FROM public.payments
    WHERE order_id = NEW.id AND status = 'confirmed' AND asaas_payment_id IS NOT NULL
    ORDER BY created_at DESC LIMIT 1;

  -- só o cancelamento feito pela cliente entra aqui; o do robô (sem aceite) e
  -- o do admin (estorno) já cuidam do próprio dinheiro
  IF v_pago IS NOT NULL AND auth.uid() = OLD.client_id
     AND NOT EXISTS (SELECT 1 FROM public.reembolsos_automaticos r WHERE r.order_id = NEW.id) THEN
    v_pct := public.percentual_de_devolucao(OLD);
    v_devolve := ROUND(v_pago * v_pct / 100.0, 2);
    INSERT INTO public.reembolsos_automaticos (order_id, motivo, origem, valor, multa, diarista_id, feito_em)
    VALUES (
      NEW.id,
      CASE WHEN v_pct = 100 THEN 'cancelado pela cliente, sem multa'
           WHEN v_pct = 0 THEN 'cancelado pela cliente em cima da hora: sem devolução'
           ELSE 'cancelado pela cliente com multa de ' || (100 - v_pct)::int || '%' END,
      'cliente_cancelou',
      v_devolve,
      v_pago - v_devolve,
      CASE WHEN OLD.status IN ('confirmed', 'en_route', 'in_progress') THEN OLD.pro_id END,
      CASE WHEN v_devolve <= 0 THEN now() END   -- nada a devolver: já fica resolvido
    );
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_z_ao_cancelar_pedido ON public.orders;
CREATE TRIGGER trg_z_ao_cancelar_pedido
  BEFORE UPDATE ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public.ao_cancelar_pedido();

-- Fila do robô, agora com o cancelamento feito pela cliente.
DROP FUNCTION IF EXISTS public.pedidos_para_reembolso();
CREATE FUNCTION public.pedidos_para_reembolso()
RETURNS TABLE (
  order_id uuid, client_id uuid, notes text, servico text, quando text,
  payment_id uuid, asaas_payment_id text, amount numeric,
  motivo text, ja_cancelado boolean, tentativas integer,
  origem text, valor numeric, multa numeric, diarista_id uuid
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $$
  WITH pago AS (
    SELECT DISTINCT ON (p.order_id) p.*
    FROM public.payments p
    WHERE p.status = 'confirmed' AND p.asaas_payment_id IS NOT NULL
    ORDER BY p.order_id, p.created_at DESC
  )
  SELECT o.id, o.client_id, o.notes, COALESCE(s.name, 'limpeza'),
         TO_CHAR(o.scheduled_date, 'DD/MM') || ' às ' || TO_CHAR(o.scheduled_time, 'HH24:MI'),
         pg.id, pg.asaas_payment_id, pg.amount,
         CASE WHEN (o.scheduled_date + o.scheduled_time) AT TIME ZONE 'America/Sao_Paulo' <= now()
              THEN 'chegou a hora marcada sem diarista'
              ELSE 'nenhuma diarista aceitou em 24 horas' END,
         false, 0, 'sem_aceite'::text, NULL::numeric, 0::numeric, NULL::uuid
  FROM public.orders o
  JOIN pago pg ON pg.order_id = o.id
  LEFT JOIN public.services s ON s.id = o.service_id
  WHERE o.pro_id IS NULL
    AND o.status IN ('scheduled', 'matching')
    AND NOT public.conta_e_de_teste(o.client_id)
    AND (pg.updated_at <= now() - interval '24 hours'
         OR (o.scheduled_date + o.scheduled_time) AT TIME ZONE 'America/Sao_Paulo' <= now())
  UNION ALL
  SELECT o.id, o.client_id, o.notes, COALESCE(s.name, 'limpeza'),
         TO_CHAR(o.scheduled_date, 'DD/MM') || ' às ' || TO_CHAR(o.scheduled_time, 'HH24:MI'),
         pg.id, pg.asaas_payment_id, pg.amount, r.motivo, true, r.tentativas,
         r.origem, r.valor, r.multa, r.diarista_id
  FROM public.reembolsos_automaticos r
  JOIN public.orders o ON o.id = r.order_id
  JOIN pago pg ON pg.order_id = o.id
  LEFT JOIN public.services s ON s.id = o.service_id
  WHERE r.feito_em IS NULL AND o.status = 'cancelled' AND r.tentativas < 30
$$;
REVOKE ALL ON FUNCTION public.pedidos_para_reembolso() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pedidos_para_reembolso() TO service_role;

-- Limpeza do que ficou para trás: pedido não aceito não guarda diarista.
UPDATE public.orders SET pro_id = NULL WHERE status = 'draft' AND pro_id IS NOT NULL;
UPDATE public.orders o SET pro_id = NULL
WHERE o.status = 'cancelled' AND o.pro_id IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM public.payments p WHERE p.order_id = o.id);

-- Pedido não pago vence sozinho: 48 horas parado, ou o dia do serviço passou.
CREATE OR REPLACE FUNCTION public.vencer_pedidos_nao_pagos()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE n integer;
BEGIN
  UPDATE public.orders o SET status = 'cancelled', pro_id = NULL, updated_at = now()
  WHERE o.status = 'draft'
    AND (o.created_at < now() - interval '48 hours'
         OR (o.scheduled_date + o.scheduled_time) AT TIME ZONE 'America/Sao_Paulo' < now())
    AND NOT EXISTS (SELECT 1 FROM public.payments p WHERE p.order_id = o.id AND p.status IN ('confirmed', 'pending'));
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END;
$function$;
REVOKE ALL ON FUNCTION public.vencer_pedidos_nao_pagos() FROM PUBLIC, anon, authenticated;

DO $$ BEGIN PERFORM cron.unschedule('jalimpo-vencer-nao-pagos'); EXCEPTION WHEN OTHERS THEN NULL; END $$;
SELECT cron.schedule('jalimpo-vencer-nao-pagos', '7 * * * *', $cron$ SELECT public.vencer_pedidos_nao_pagos() $cron$);

-- Pedido que nunca foi pago e foi cancelado (pela cliente ou por vencer) não
-- gera aviso de "Pedido cancelado" para ninguém.
DO $$
DECLARE v text;
BEGIN
  v := pg_get_functiondef('public.create_order_notification'::regproc);
  IF position('jalimpo:sem-aviso-de-rascunho' in v) = 0 THEN
    v := replace(v,
      'IF TG_OP = ''UPDATE'' AND NEW.status IS DISTINCT FROM OLD.status THEN',
      'IF TG_OP = ''UPDATE'' AND NEW.status IS DISTINCT FROM OLD.status THEN
    -- jalimpo:sem-aviso-de-rascunho
    IF NEW.status = ''cancelled'' AND OLD.status = ''draft'' THEN
      RETURN NEW;
    END IF;');
    EXECUTE v;
  END IF;
END $$;
