-- 01/12/2026: só diarista EM OPERAÇÃO recebe e aceita pedido.
-- Em operação = aprovada, ativa e abriu o app nos últimos 30 dias.
-- Conta parada, conta de demonstração e conta de teste ficam de fora.
-- Pode rodar de novo sem efeito colateral.

-- ───────── 1) Contas de teste em pista separada ─────────
-- Pedido de cliente de teste só chega em diarista de teste (e vice-versa),
-- para dar para testar em produção sem acordar diarista de verdade.
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS conta_de_teste boolean NOT NULL DEFAULT false;

UPDATE public.profiles p SET conta_de_teste = true
WHERE NOT p.conta_de_teste AND (
  p.user_id IN (
    SELECT id FROM auth.users
    WHERE email LIKE '%@jalimpo.test'
       OR email IN ('diarista.demo@jalimpo.com')
       OR email LIKE '%+diaristateste@%' OR email LIKE '%+clienteteste@%'
  )
  -- contas pessoais do Almir usadas para testar (ele não é diarista)
  OR p.user_id IN ('4f4e7bec-a60c-44a3-81a8-e40af8649744', 'd887bccd-b504-45d6-9401-0e2c685e59e0')
);

CREATE OR REPLACE FUNCTION public.conta_e_de_teste(p_user uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $$ SELECT COALESCE((SELECT conta_de_teste FROM public.profiles WHERE user_id = p_user), false) $$;

-- ───────── 2) Última vez que a diarista abriu o app ─────────
ALTER TABLE public.pro_profiles ADD COLUMN IF NOT EXISTS last_seen_at timestamptz;

UPDATE public.pro_profiles pp
SET last_seen_at = GREATEST(
  u.last_sign_in_at,
  CASE WHEN EXISTS (SELECT 1 FROM public.device_tokens d WHERE d.user_id = pp.user_id) THEN pp.updated_at END
)
FROM auth.users u
WHERE u.id = pp.user_id AND pp.last_seen_at IS NULL;

CREATE OR REPLACE FUNCTION public.diarista_em_operacao(p_user uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.pro_profiles pp
    WHERE pp.user_id = p_user
      AND pp.verified = true
      AND pp.status = 'active'
      AND pp.last_seen_at > now() - interval '30 days'
  )
$$;

-- ───────── 3) Brechas: diarista não se aprova sozinha ─────────
-- A permissão deixava a própria diarista gravar verified/status no perfil e
-- "approved" no próprio documento. Agora só o admin (ou o sistema) muda isso.
CREATE OR REPLACE FUNCTION public.proteger_pro_profile()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL OR public.is_admin(v_uid)
     OR current_setting('jalimpo.sistema', true) = '1' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.verified := false;
    NEW.status := 'pending';
    NEW.jobs_done := 0;
    NEW.last_seen_at := now();
    RETURN NEW;
  END IF;
  NEW.verified := OLD.verified;
  NEW.status := OLD.status;
  NEW.rating := OLD.rating;
  NEW.jobs_done := OLD.jobs_done;
  IF v_uid = NEW.user_id THEN
    NEW.last_seen_at := now();  -- qualquer uso do app pela diarista conta como presença
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_a_proteger_pro_profile ON public.pro_profiles;
CREATE TRIGGER trg_a_proteger_pro_profile
  BEFORE INSERT OR UPDATE ON public.pro_profiles
  FOR EACH ROW EXECUTE FUNCTION public.proteger_pro_profile();

CREATE OR REPLACE FUNCTION public.proteger_pro_documento()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL OR public.is_admin(v_uid) THEN
    RETURN NEW;
  END IF;
  -- documento enviado ou trocado pela diarista sempre volta para análise
  NEW.status := 'pending';
  NEW.reviewed_at := NULL;
  NEW.reviewed_by := NULL;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_a_proteger_pro_documento ON public.pro_documents;
CREATE TRIGGER trg_a_proteger_pro_documento
  BEFORE INSERT OR UPDATE ON public.pro_documents
  FOR EACH ROW EXECUTE FUNCTION public.proteger_pro_documento();

CREATE OR REPLACE FUNCTION public.proteger_conta_de_teste()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.is_admin(auth.uid()) THEN
    IF TG_OP = 'INSERT' THEN NEW.conta_de_teste := false;
    ELSE NEW.conta_de_teste := OLD.conta_de_teste; END IF;
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_a_proteger_conta_de_teste ON public.profiles;
CREATE TRIGGER trg_a_proteger_conta_de_teste
  BEFORE INSERT OR UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.proteger_conta_de_teste();

-- ───────── 4) Quem o cliente "encontra" ─────────
CREATE OR REPLACE FUNCTION public.find_matching_pros(
  p_lat double precision,
  p_lng double precision,
  p_zone_id uuid,
  p_max_km double precision DEFAULT 15.0,
  p_limit integer DEFAULT 10,
  p_exclude_client uuid DEFAULT NULL::uuid
)
RETURNS TABLE(user_id uuid, rating numeric, jobs_done integer, verified boolean, available_now boolean, distance_km double precision, same_zone boolean)
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $function$
  SELECT
    pp.user_id,
    pp.rating,
    pp.jobs_done,
    pp.verified,
    pp.available_now,
    CASE
      WHEN pp.current_lat IS NULL OR pp.current_lng IS NULL THEN NULL
      ELSE public.haversine_km(p_lat, p_lng, pp.current_lat::double precision, pp.current_lng::double precision)
    END AS distance_km,
    EXISTS (
      SELECT 1 FROM public.pro_zones pz
      WHERE pz.user_id = pp.user_id AND pz.zone_id = p_zone_id
    ) AS same_zone
  FROM public.pro_profiles pp
  WHERE public.diarista_em_operacao(pp.user_id)
    AND public.conta_e_de_teste(pp.user_id) = public.conta_e_de_teste(COALESCE(p_exclude_client, auth.uid()))
    AND (p_exclude_client IS NULL OR pp.user_id <> p_exclude_client)
  ORDER BY distance_km ASC NULLS LAST, pp.rating DESC NULLS LAST, pp.jobs_done DESC NULLS LAST
  LIMIT p_limit;
$function$;

-- ───────── 5) Avisos: diaristas em operação + administração ─────────
CREATE OR REPLACE FUNCTION public.notify_pros_new_order()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_servico text;
  v_bairro text;
  v_entrou boolean;
  v_teste boolean;
  v_avisadas integer;
  v_quando text;
BEGIN
  IF NEW.pro_id IS NOT NULL OR NEW.status NOT IN ('matching', 'scheduled') THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    v_entrou := true;
  ELSE
    v_entrou := OLD.status IS DISTINCT FROM NEW.status OR OLD.pro_id IS NOT NULL;
  END IF;
  IF NOT v_entrou THEN
    RETURN NEW;
  END IF;

  SELECT name INTO v_servico FROM public.services WHERE id = NEW.service_id;
  SELECT neighborhood INTO v_bairro FROM public.addresses WHERE id = NEW.address_id;
  v_teste := public.conta_e_de_teste(NEW.client_id);
  v_quando := COALESCE(v_servico, 'Limpeza') || ' em ' || TO_CHAR(NEW.scheduled_date::date, 'DD/MM') ||
      ' às ' || TO_CHAR(NEW.scheduled_time::time, 'HH24:MI') ||
      COALESCE(' no bairro ' || NULLIF(btrim(v_bairro), ''), '');

  INSERT INTO public.notifications (user_id, title, message, type, read, data)
  SELECT
    pp.user_id,
    'Novo pedido disponível! 🧹',
    v_quando || '. Abra o app para aceitar; a primeira que aceitar fica com o pedido.',
    'new_order',
    false,
    jsonb_build_object('order_id', NEW.id)
  FROM public.pro_profiles pp
  WHERE public.diarista_em_operacao(pp.user_id)
    AND public.conta_e_de_teste(pp.user_id) = v_teste
    AND pp.user_id <> NEW.client_id;
  GET DIAGNOSTICS v_avisadas = ROW_COUNT;

  -- A administração acompanha todo pedido pago (menos os de teste).
  IF NOT v_teste THEN
    INSERT INTO public.notifications (user_id, title, message, type, read, data)
    SELECT ur.user_id,
      CASE WHEN v_avisadas = 0 THEN '⚠️ Pedido pago SEM diarista em operação'
           ELSE 'Pedido pago aguardando diarista' END,
      v_quando || '. ' || CASE WHEN v_avisadas = 0
        THEN 'Nenhuma diarista em operação para avisar. Fale com as diaristas agora.'
        ELSE v_avisadas || ' diarista(s) avisada(s). Acompanhe até alguma aceitar.' END,
      'admin_order', false, jsonb_build_object('order_id', NEW.id)
    FROM public.user_roles ur
    WHERE ur.role = 'admin'::public.app_role;
  END IF;

  RETURN NEW;
END;
$function$;

-- ───────── 6) Mural: só diarista em operação, na mesma pista ─────────
CREATE OR REPLACE VIEW public.available_orders_safe WITH (security_barrier = true) AS
 SELECT o.id,
    o.service_id,
    o.scheduled_date,
    o.scheduled_time,
    o.duration_hours,
    o.total_price,
    o.status,
    o.created_at,
    o.zone_fee,
    o.surge_multiplier,
    a.city,
    a.neighborhood,
    a.state,
    a.zone_id,
    z.name AS zone_name,
    z.center_lat AS zone_center_lat,
    z.center_lng AS zone_center_lng,
    o.discount
   FROM orders o
     LEFT JOIN addresses a ON a.id = o.address_id
     LEFT JOIN zones z ON z.id = a.zone_id
  WHERE o.pro_id IS NULL
    AND (o.status = ANY (ARRAY['scheduled'::order_status, 'matching'::order_status]))
    AND has_role(auth.uid(), 'pro'::app_role)
    AND public.diarista_em_operacao(auth.uid())
    AND public.conta_e_de_teste(o.client_id) = public.conta_e_de_teste(auth.uid());

-- ───────── 7) Aceite: só em operação e sem dois serviços no mesmo horário ─────────
CREATE OR REPLACE FUNCTION public.validate_order_change()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_base numeric;
  v_dur numeric;
  v_fee numeric := 0;
  v_surge numeric := 1.0;
  v_changed text[];
BEGIN
  IF v_uid IS NULL OR public.is_admin(v_uid) THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    SELECT base_price, duration_hours INTO v_base, v_dur
      FROM public.services WHERE id = NEW.service_id;
    IF v_base IS NULL THEN
      RAISE EXCEPTION 'Serviço inválido';
    END IF;
    IF NEW.address_id IS NOT NULL THEN
      SELECT COALESCE(z.fee_extra, 0), COALESCE(zr.surge_multiplier, 1.0)
        INTO v_fee, v_surge
        FROM public.addresses a
        LEFT JOIN public.zones z ON z.id = a.zone_id
        LEFT JOIN public.zone_rules zr ON zr.zone_id = a.zone_id AND zr.active = true
        WHERE a.id = NEW.address_id;
      v_fee := COALESCE(v_fee, 0);
      v_surge := COALESCE(v_surge, 1.0);
    END IF;
    NEW.base_price := v_base;
    NEW.duration_hours := v_dur;
    NEW.zone_fee := v_fee;
    NEW.surge_multiplier := v_surge;
    NEW.discount := 0;
    NEW.total_price := GREATEST(0, (v_base + v_fee) * v_surge);
    NEW.client_rating := NULL;
    NEW.client_review := NULL;
    NEW.pro_rating := NULL;
    NEW.completed_at := NULL;
    -- Sempre nasce sem pagamento e sem diarista; depois do pagamento o
    -- pedido entra no mural e a primeira diarista que aceitar fica com ele.
    NEW.pro_id := NULL;
    NEW.status := 'draft';
    RETURN NEW;
  END IF;

  SELECT COALESCE(array_agg(n.key), '{}') INTO v_changed
  FROM jsonb_each(to_jsonb(NEW)) n
  WHERE n.value IS DISTINCT FROM (to_jsonb(OLD) -> n.key)
    AND n.key <> 'updated_at';

  IF COALESCE(array_length(v_changed, 1), 0) = 0 THEN
    RETURN NEW;
  END IF;

  IF v_uid = OLD.client_id
     AND NEW.status = 'cancelled'
     AND OLD.status IN ('draft','scheduled','matching','confirmed','en_route','in_progress')
     AND v_changed <@ ARRAY['status']::text[] THEN
    RETURN NEW;
  END IF;

  IF v_uid = OLD.client_id
     AND OLD.status = 'completed' AND NEW.status = 'rated'
     AND v_changed <@ ARRAY['status','client_rating','client_review']::text[]
     AND NEW.client_rating IS NOT NULL
     AND NEW.client_rating BETWEEN 1 AND 5 THEN
    RETURN NEW;
  END IF;

  IF OLD.pro_id IS NULL
     AND NEW.pro_id = v_uid
     AND public.has_role(v_uid, 'pro')
     AND OLD.status IN ('scheduled','matching') AND NEW.status = 'confirmed'
     AND v_changed <@ ARRAY['pro_id','status','commission_percent']::text[] THEN -- a comissão quem grava é o gatilho fixar_comissao_do_pedido, nunca a diarista
    IF NOT public.diarista_em_operacao(v_uid)
       OR public.conta_e_de_teste(v_uid) <> public.conta_e_de_teste(OLD.client_id) THEN
      RAISE EXCEPTION 'Seu cadastro ainda não está liberado para aceitar pedidos.';
    END IF;
    IF EXISTS (
      SELECT 1 FROM public.orders o
      WHERE o.pro_id = v_uid
        AND o.id <> OLD.id
        AND o.status IN ('confirmed','en_route','in_progress')
        AND o.scheduled_date = OLD.scheduled_date
        AND o.scheduled_time < OLD.scheduled_time + make_interval(mins => (COALESCE(OLD.duration_hours, 4) * 60)::int)
        AND OLD.scheduled_time < o.scheduled_time + make_interval(mins => (COALESCE(o.duration_hours, 4) * 60)::int)
    ) THEN
      RAISE EXCEPTION 'Você já tem um serviço nesse dia e horário. Confira a sua agenda.';
    END IF;
    RETURN NEW;
  END IF;

  IF v_uid = OLD.pro_id THEN
    IF (OLD.status = 'confirmed'   AND NEW.status = 'en_route'
        AND v_changed <@ ARRAY['status']::text[])
    OR (OLD.status = 'en_route'    AND NEW.status = 'in_progress'
        AND v_changed <@ ARRAY['status']::text[])
    OR (OLD.status = 'in_progress' AND NEW.status = 'completed'
        AND v_changed <@ ARRAY['status','completed_at']::text[]) THEN
      IF NEW.status = 'completed' THEN
        NEW.completed_at := now();
      END IF;
      RETURN NEW;
    END IF;
  END IF;

  RAISE EXCEPTION 'Alteração de pedido não autorizada (colunas: %)', array_to_string(v_changed, ', ');
END;
$function$;

DROP TRIGGER IF EXISTS trg_pedido_nasce_sem_diarista ON public.orders;
DROP FUNCTION IF EXISTS public.pedido_nasce_sem_diarista();

-- ───────── 8) Depois do aceite, da conclusão e da avaliação ─────────
CREATE OR REPLACE FUNCTION public.pedido_efeitos()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE
  v_nome text;
  v_servico text;
BEGIN
  -- diarista aceitou: a administração fica sabendo
  IF OLD.pro_id IS NULL AND NEW.pro_id IS NOT NULL AND NOT public.conta_e_de_teste(NEW.client_id) THEN
    SELECT full_name INTO v_nome FROM public.profiles WHERE user_id = NEW.pro_id;
    SELECT name INTO v_servico FROM public.services WHERE id = NEW.service_id;
    INSERT INTO public.notifications (user_id, title, message, type, read, data)
    SELECT ur.user_id, 'Diarista aceitou o pedido ✅',
      COALESCE(v_nome, 'Uma diarista') || ' aceitou ' || COALESCE(v_servico, 'o serviço') || ' de ' ||
        TO_CHAR(NEW.scheduled_date::date, 'DD/MM') || ' às ' || TO_CHAR(NEW.scheduled_time::time, 'HH24:MI') || '.',
      'admin_order', false, jsonb_build_object('order_id', NEW.id)
    FROM public.user_roles ur WHERE ur.role = 'admin'::public.app_role;
  END IF;

  -- serviço concluído conta para a diarista; avaliação atualiza a nota dela
  IF NEW.pro_id IS NOT NULL AND (
       (NEW.status = 'completed' AND OLD.status IS DISTINCT FROM 'completed')
    OR (NEW.status = 'rated' AND OLD.status IS DISTINCT FROM 'rated')) THEN
    PERFORM set_config('jalimpo.sistema', '1', true);
    UPDATE public.pro_profiles pp SET
      jobs_done = (SELECT count(*) FROM public.orders o WHERE o.pro_id = NEW.pro_id AND o.status IN ('completed','rated','paid_out')),
      rating = COALESCE((SELECT round(avg(o.client_rating)::numeric, 2) FROM public.orders o WHERE o.pro_id = NEW.pro_id AND o.client_rating IS NOT NULL), pp.rating)
    WHERE pp.user_id = NEW.pro_id;
    PERFORM set_config('jalimpo.sistema', '', true);
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_pedido_efeitos ON public.orders;
CREATE TRIGGER trg_pedido_efeitos
  AFTER UPDATE ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public.pedido_efeitos();
