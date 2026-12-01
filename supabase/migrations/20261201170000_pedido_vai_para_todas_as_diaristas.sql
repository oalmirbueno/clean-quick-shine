-- 01/12/2026: pedido pago vai para todas as diaristas aprovadas (mural);
-- a primeira que aceitar fica com ele. Antes o app reservava sozinho uma
-- diarista (às vezes uma conta parada, sem o app instalado) e avisava as
-- outras de um pedido que elas não conseguiam ver.
-- Pode rodar de novo sem efeito colateral.

-- 1) Quem conta como diarista apta: aprovada e não suspensa/reprovada.
--    Não exige mais "estar online" nem ter zona marcada à mão.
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
  WHERE pp.verified = true
    AND COALESCE(pp.status::text, '') NOT IN ('suspended', 'rejected')
    AND (p_exclude_client IS NULL OR pp.user_id <> p_exclude_client)
  ORDER BY distance_km ASC NULLS LAST, pp.rating DESC NULLS LAST, pp.jobs_done DESC NULLS LAST
  LIMIT p_limit;
$function$;

-- 2) Aviso "novo pedido": só quando o pedido está de fato no mural
--    (pago e sem diarista), e já dizendo qual é o serviço, o dia e o bairro.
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

  INSERT INTO public.notifications (user_id, title, message, type, read, data)
  SELECT
    pp.user_id,
    'Novo pedido disponível! 🧹',
    COALESCE(v_servico, 'Limpeza') || ' em ' || TO_CHAR(NEW.scheduled_date::date, 'DD/MM') ||
      ' às ' || TO_CHAR(NEW.scheduled_time::time, 'HH24:MI') ||
      COALESCE(' no bairro ' || NULLIF(v_bairro, ''), '') ||
      '. Abra o app para aceitar; a primeira que aceitar fica com o pedido.',
    'new_order',
    false,
    jsonb_build_object('order_id', NEW.id)
  FROM public.pro_profiles pp
  WHERE pp.verified = true
    AND COALESCE(pp.status::text, '') NOT IN ('suspended', 'rejected')
    AND pp.user_id <> NEW.client_id;

  RETURN NEW;
END;
$function$;

-- 2b) O aviso de mudança do pedido estava ligado duas vezes (cliente recebia
--     "Pedido confirmado" em dobro). Fica só trg_create_order_notification.
DROP TRIGGER IF EXISTS on_order_change_notify ON public.orders;

-- 3) Diaristas aprovadas que ficaram sem praça marcada entram em Brusque.
INSERT INTO public.pro_zones (user_id, zone_id)
SELECT pp.user_id, z.id
FROM public.pro_profiles pp
CROSS JOIN public.zones z
WHERE z.name = 'Brusque' AND z.active
  AND pp.verified = true
  AND NOT EXISTS (SELECT 1 FROM public.pro_zones pz WHERE pz.user_id = pp.user_id);

-- 4) Vale também para a versão antiga do app (a da loja ainda reserva uma
--    diarista sozinha): pedido criado pelo cliente sempre nasce sem diarista.
CREATE OR REPLACE FUNCTION public.pedido_nasce_sem_diarista()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.is_admin(auth.uid()) THEN
    NEW.pro_id := NULL;
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_pedido_nasce_sem_diarista ON public.orders;
CREATE TRIGGER trg_pedido_nasce_sem_diarista
  BEFORE INSERT ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public.pedido_nasce_sem_diarista();

-- 5) Endereço sem ponto no mapa, em cidade atendida, recebe o centro da
--    praça. Antes o pedido parava em "ninguém disponível".
CREATE OR REPLACE FUNCTION public.auto_assign_zone()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_lat numeric;
  v_lng numeric;
BEGIN
  IF NEW.lat IS NULL OR NEW.lng IS NULL THEN
    SELECT z.center_lat, z.center_lng INTO v_lat, v_lng
    FROM public.zones z
    WHERE z.active AND lower(btrim(z.name)) = lower(btrim(COALESCE(NEW.city, '')))
      AND z.center_lat IS NOT NULL AND z.center_lng IS NOT NULL
    LIMIT 1;
    IF v_lat IS NOT NULL THEN
      NEW.lat := v_lat;
      NEW.lng := v_lng;
    END IF;
  END IF;
  IF NEW.lat IS NOT NULL AND NEW.lng IS NOT NULL THEN
    NEW.zone_id := public.find_nearest_zone(NEW.lat::DOUBLE PRECISION, NEW.lng::DOUBLE PRECISION);
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_auto_assign_zone ON public.addresses;
CREATE TRIGGER trg_auto_assign_zone
  BEFORE INSERT OR UPDATE ON public.addresses
  FOR EACH ROW EXECUTE FUNCTION public.auto_assign_zone();

-- Endereços antigos de Brusque que ficaram sem ponto (o gatilho preenche).
UPDATE public.addresses SET city = city
WHERE (lat IS NULL OR lng IS NULL)
  AND lower(btrim(city)) IN (SELECT lower(btrim(name)) FROM public.zones WHERE active);
