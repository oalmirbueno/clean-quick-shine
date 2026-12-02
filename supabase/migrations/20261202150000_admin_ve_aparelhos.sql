-- 02/12/2026: o admin precisa saber quem tem o app instalado (para a tela de Diaristas).
DROP POLICY IF EXISTS "Admins veem aparelhos" ON public.device_tokens;
CREATE POLICY "Admins veem aparelhos" ON public.device_tokens
  FOR SELECT USING (public.is_admin(auth.uid()));
