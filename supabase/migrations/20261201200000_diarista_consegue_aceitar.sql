-- 01/12/2026: o aceite do pedido não gravava nada.
-- Para atualizar um pedido o banco exige que a diarista consiga LER a linha,
-- e ela só lia pedidos já atribuídos a ela. Resultado: tocar em "Aceitar"
-- devolvia "pedido não está mais disponível" para todo mundo.
-- Agora a diarista em operação lê o pedido que está no mural (pago e sem
-- diarista), na mesma pista (teste com teste). O endereço completo continua
-- protegido pela tabela de endereços até o aceite.
DROP POLICY IF EXISTS "Pros can view orders on the board" ON public.orders;
CREATE POLICY "Pros can view orders on the board" ON public.orders
  FOR SELECT TO authenticated
  USING (
    pro_id IS NULL
    AND status = ANY (ARRAY['scheduled'::order_status, 'matching'::order_status])
    AND public.has_role(auth.uid(), 'pro'::app_role)
    AND public.diarista_em_operacao(auth.uid())
    AND public.conta_e_de_teste(client_id) = public.conta_e_de_teste(auth.uid())
  );

-- A diarista precisa do nome e do telefone da cliente desde o aceite (antes
-- só enxergava com o serviço em andamento, e a tela mostrava os dados dela mesma).
DROP POLICY IF EXISTS "Pros can view client profiles for active orders" ON public.profiles;
CREATE POLICY "Pros can view client profiles for active orders" ON public.profiles
  FOR SELECT
  USING (user_id IN (
    SELECT orders.client_id FROM public.orders
    WHERE orders.pro_id = auth.uid()
      AND orders.status = ANY (ARRAY['confirmed'::order_status, 'en_route'::order_status, 'in_progress'::order_status, 'completed'::order_status, 'rated'::order_status])
  ));
