-- 01/12/2026 (Almir): cliente e diarista não veem o telefone uma da outra.
-- Com o telefone na tela, combinam por fora e a plataforma perde a comissão.
-- O contato é só pelo chat do app.
--
-- Antes, duas permissões deixavam ler a LINHA INTEIRA do cadastro da outra
-- pessoa do pedido (telefone, CPF e código do Asaas junto com o nome).
-- Agora o app lê nome e foto por uma visão que só tem essas colunas.

DROP POLICY IF EXISTS "Pros can view client profiles for active orders" ON public.profiles;
DROP POLICY IF EXISTS "Clients can view pro profiles for their orders" ON public.profiles;

CREATE OR REPLACE VIEW public.pessoas_dos_meus_pedidos WITH (security_barrier = true) AS
SELECT p.user_id, p.full_name, p.avatar_url
FROM public.profiles p
WHERE EXISTS (
  SELECT 1 FROM public.orders o
  WHERE
    -- a diarista vê o nome da cliente depois de aceitar
    (o.pro_id = auth.uid() AND o.client_id = p.user_id
       AND o.status = ANY (ARRAY['confirmed'::order_status, 'en_route'::order_status, 'in_progress'::order_status, 'completed'::order_status, 'rated'::order_status]))
    -- a cliente vê o nome da diarista do pedido dela
    OR (o.client_id = auth.uid() AND o.pro_id = p.user_id)
);

REVOKE ALL ON public.pessoas_dos_meus_pedidos FROM PUBLIC, anon;
GRANT SELECT ON public.pessoas_dos_meus_pedidos TO authenticated;
