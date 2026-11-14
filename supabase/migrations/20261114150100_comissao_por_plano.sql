-- Comissão por plano da diarista (reunião de 14/11/2026; aprovado por Almir e Marli).
-- Gratuito 20%, PRO 15%, ELITE 10%, PREMIUM 10%. Só acrescenta ou substitui; nada é apagado.
-- A comissão fica gravada em cada pedido quando a diarista é atribuída: se ela
-- trocar de plano depois, os pedidos já aceitos não mudam.

-- 1) Comissão no plano
ALTER TABLE public.pro_plans
  ADD COLUMN IF NOT EXISTS commission_percent numeric NOT NULL DEFAULT 20
  CHECK (commission_percent >= 0 AND commission_percent <= 50);

UPDATE public.pro_plans SET commission_percent = 20 WHERE type = 'free';
UPDATE public.pro_plans SET commission_percent = 15, monthly_price = 49.90,
  features = '["Comissão de 15% (em vez de 20%)", "Prioridade para receber pedidos", "Destaque no perfil"]'::jsonb
  WHERE type = 'pro';
UPDATE public.pro_plans SET commission_percent = 10, monthly_price = 99.90,
  features = '["Comissão de 10% (em vez de 20%)", "Máxima prioridade para receber pedidos", "Selo ELITE no perfil"]'::jsonb
  WHERE type = 'elite';
UPDATE public.pro_plans SET
  features = '["Comissão de 20%", "Receba pedidos perto de você", "Saque pelo app"]'::jsonb
  WHERE type = 'free';

-- 2) PREMIUM criado DESLIGADO (liga em Admin → Planos quando for divulgar)
INSERT INTO public.pro_plans (name, type, monthly_price, priority_boost, access_categories, features, active, commission_percent)
SELECT 'PREMIUM', 'premium', 149.90, 10, '[]'::jsonb,
       '["Comissão de 10% (em vez de 20%)", "Uniforme e crachá na entrada", "Kit de produtos a cada 3 meses", "Selo PREMIUM no perfil", "Máxima prioridade para receber pedidos"]'::jsonb,
       false, 10
WHERE NOT EXISTS (SELECT 1 FROM public.pro_plans WHERE type = 'premium');

-- 3) Comissão gravada no pedido
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS commission_percent numeric;

CREATE OR REPLACE FUNCTION public.comissao_da_diarista(p_user_id uuid)
RETURNS numeric LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT COALESCE((
    SELECT p.commission_percent
    FROM public.pro_subscriptions s
    JOIN public.pro_plans p ON p.id = s.plan_id
    WHERE s.user_id = p_user_id AND s.status = 'active'
    ORDER BY s.created_at DESC
    LIMIT 1
  ), 20);
$$;
REVOKE ALL ON FUNCTION public.comissao_da_diarista(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.comissao_da_diarista(uuid) TO authenticated;

-- O valor nunca vem do aplicativo: é sempre calculado aqui.
CREATE OR REPLACE FUNCTION public.fixar_comissao_do_pedido()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.commission_percent := CASE WHEN NEW.pro_id IS NULL THEN NULL
                                   ELSE public.comissao_da_diarista(NEW.pro_id) END;
    RETURN NEW;
  END IF;

  IF NEW.pro_id IS DISTINCT FROM OLD.pro_id THEN
    NEW.commission_percent := CASE WHEN NEW.pro_id IS NULL THEN NULL
                                   ELSE public.comissao_da_diarista(NEW.pro_id) END;
  ELSIF OLD.commission_percent IS NULL AND NEW.pro_id IS NOT NULL
        AND OLD.status IN ('draft', 'scheduled', 'matching', 'confirmed') THEN
    NEW.commission_percent := public.comissao_da_diarista(NEW.pro_id);
  ELSE
    NEW.commission_percent := OLD.commission_percent;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_a_fixar_comissao_do_pedido ON public.orders;
CREATE TRIGGER trg_a_fixar_comissao_do_pedido
  BEFORE INSERT OR UPDATE ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public.fixar_comissao_do_pedido();

-- Pedidos antigos ficam sem valor gravado, o que vale como os 20% de sempre.

-- 4) Saldo da diarista respeita a comissão de cada pedido
CREATE OR REPLACE FUNCTION public.calculate_pro_available_balance(p_user_id uuid)
RETURNS numeric
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  released_earnings numeric;
  consumed_withdrawals numeric;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext(p_user_id::text));

  SELECT COALESCE(SUM((total_price + COALESCE(discount, 0)) * (1 - COALESCE(commission_percent, 20) / 100.0)), 0)
  INTO released_earnings
  FROM public.orders
  WHERE pro_id = p_user_id
    AND (
      status = 'rated'
      OR (status = 'completed' AND completed_at <= now() - interval '48 hours')
    );

  SELECT COALESCE(SUM(amount), 0)
  INTO consumed_withdrawals
  FROM public.withdrawals
  WHERE user_id = p_user_id AND status IN ('pending', 'processing', 'completed');

  RETURN GREATEST(0, released_earnings - consumed_withdrawals);
END;
$$;

-- 5) Aviso de pedido mostra o ganho com a comissão do pedido
CREATE OR REPLACE FUNCTION public.create_order_notification()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  notification_title TEXT;
  notification_message TEXT;
  notification_type TEXT;
  target_user_id UUID;
  pro_earning NUMERIC;
BEGIN
  -- When a pro is assigned to an order
  IF TG_OP = 'UPDATE' AND NEW.pro_id IS NOT NULL AND OLD.pro_id IS NULL THEN
    INSERT INTO public.notifications (user_id, title, message, type, data)
    VALUES (
      NEW.pro_id,
      'Novo serviço atribuído',
      'Você foi selecionado para um novo serviço agendado para ' || TO_CHAR(NEW.scheduled_date::date, 'DD/MM/YYYY') || ' às ' || NEW.scheduled_time,
      'order',
      jsonb_build_object('order_id', NEW.id)
    );
  END IF;

  -- When order status changes
  IF TG_OP = 'UPDATE' AND NEW.status IS DISTINCT FROM OLD.status THEN
    CASE NEW.status
      WHEN 'confirmed' THEN
        notification_title := 'Pedido confirmado';
        notification_message := 'Seu pedido foi confirmado pelo profissional.';
        notification_type := 'success';
        target_user_id := NEW.client_id;
      WHEN 'en_route' THEN
        notification_title := 'Profissional a caminho';
        notification_message := 'O profissional está a caminho do local.';
        notification_type := 'info';
        target_user_id := NEW.client_id;
      WHEN 'in_progress' THEN
        notification_title := 'Serviço iniciado';
        notification_message := 'O serviço foi iniciado.';
        notification_type := 'info';
        target_user_id := NEW.client_id;
      WHEN 'completed' THEN
        notification_title := 'Serviço concluído';
        notification_message := 'O serviço foi concluído. Avalie o profissional!';
        notification_type := 'success';
        target_user_id := NEW.client_id;
        IF NEW.pro_id IS NOT NULL THEN
          INSERT INTO public.notifications (user_id, title, message, type, data)
          VALUES (
            NEW.pro_id,
            'Serviço concluído',
            'Você concluiu o serviço. O saldo libera com a avaliação do cliente ou em até 48 horas.',
            'success',
            jsonb_build_object('order_id', NEW.id)
          );
        END IF;
      WHEN 'rated' THEN
        -- Notify the pro that the client rated and balance is available for withdrawal
        IF NEW.pro_id IS NOT NULL THEN
          pro_earning := ROUND((NEW.total_price + COALESCE(NEW.discount, 0)) * (1 - COALESCE(NEW.commission_percent, 20) / 100.0), 2);
          INSERT INTO public.notifications (user_id, title, message, type, data)
          VALUES (
            NEW.pro_id,
            'Saldo disponível para saque! 💰',
            'O cliente avaliou o serviço. R$ ' || REPLACE(pro_earning::TEXT, '.', ',') || ' já está disponível para saque.',
            'success',
            jsonb_build_object('order_id', NEW.id, 'amount', pro_earning)
          );
        END IF;
        -- Skip default notification
        RETURN NEW;
      WHEN 'cancelled' THEN
        notification_title := 'Pedido cancelado';
        notification_message := 'O pedido foi cancelado.';
        notification_type := 'warning';
        target_user_id := NEW.client_id;
        IF NEW.pro_id IS NOT NULL THEN
          INSERT INTO public.notifications (user_id, title, message, type, data)
          VALUES (
            NEW.pro_id,
            'Pedido cancelado',
            'Um pedido atribuído a você foi cancelado.',
            'warning',
            jsonb_build_object('order_id', NEW.id)
          );
        END IF;
      ELSE
        RETURN NEW;
    END CASE;

    IF target_user_id IS NOT NULL AND notification_title IS NOT NULL THEN
      INSERT INTO public.notifications (user_id, title, message, type, data)
      VALUES (
        target_user_id,
        notification_title,
        notification_message,
        notification_type,
        jsonb_build_object('order_id', NEW.id)
      );
    END IF;
  END IF;

  RETURN NEW;
END;
$function$;
