-- 01/12/2026 (Almir): o chat do pedido não deixa passar telefone.
-- O banco troca o número por "[número oculto]" antes de gravar, então vale
-- para qualquer versão do app. Também esconde link de WhatsApp e e-mail.
-- A administração é avisada na primeira tentativa de cada pessoa em cada pedido.

ALTER TABLE public.order_messages ADD COLUMN IF NOT EXISTS contato_bloqueado boolean NOT NULL DEFAULT false;

CREATE OR REPLACE FUNCTION public.texto_sem_contato(p_texto text)
RETURNS text LANGUAGE plpgsql IMMUTABLE
AS $function$
DECLARE
  v text := p_texto;
BEGIN
  IF v IS NULL THEN RETURN NULL; END IF;
  -- links de WhatsApp
  v := regexp_replace(v, '(https?://)?(wa\.me|api\.whatsapp\.com|chat\.whatsapp\.com|wa\.link)/\S*', '[contato oculto]', 'gi');
  -- e-mail
  v := regexp_replace(v, '[A-Za-z0-9._%+\-]+\s*@\s*[A-Za-z0-9.\-]+\.[A-Za-z]{2,}', '[contato oculto]', 'g');
  -- telefone: 8 ou mais dígitos, mesmo separados por espaço, ponto, traço ou parênteses
  v := regexp_replace(v, '\+?(\d[\s().\-]*){7,}\d', '[número oculto]', 'g');
  RETURN v;
END;
$function$;

CREATE OR REPLACE FUNCTION public.chat_sem_telefone()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE
  v_limpo text;
  v_nome text;
BEGIN
  IF NEW.content IS NULL OR (auth.uid() IS NOT NULL AND public.is_admin(auth.uid())) THEN
    RETURN NEW;
  END IF;
  v_limpo := public.texto_sem_contato(NEW.content);
  IF v_limpo IS DISTINCT FROM NEW.content THEN
    NEW.content := v_limpo;
    NEW.contato_bloqueado := true;
    -- avisa a administração uma vez por pessoa em cada pedido
    IF TG_OP = 'INSERT' AND NOT public.conta_e_de_teste(NEW.sender_id) AND NOT EXISTS (
      SELECT 1 FROM public.order_messages m
      WHERE m.order_id = NEW.order_id AND m.sender_id = NEW.sender_id AND m.contato_bloqueado
    ) THEN
      SELECT full_name INTO v_nome FROM public.profiles WHERE user_id = NEW.sender_id;
      INSERT INTO public.notifications (user_id, title, message, type, read, data)
      SELECT ur.user_id, 'Tentativa de passar contato no chat',
        COALESCE(v_nome, 'Alguém') || ' (' || COALESCE(NEW.sender_role, 'usuário') ||
          ') tentou enviar telefone, e-mail ou link de WhatsApp no chat de um pedido. O app escondeu o contato.',
        'admin_order', false, jsonb_build_object('order_id', NEW.order_id)
      FROM public.user_roles ur WHERE ur.role = 'admin'::public.app_role;
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_a_chat_sem_telefone ON public.order_messages;
CREATE TRIGGER trg_a_chat_sem_telefone
  BEFORE INSERT OR UPDATE OF content ON public.order_messages
  FOR EACH ROW EXECUTE FUNCTION public.chat_sem_telefone();
