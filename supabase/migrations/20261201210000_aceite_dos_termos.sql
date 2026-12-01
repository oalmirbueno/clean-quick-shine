-- 01/12/2026: guarda quando a pessoa aceitou os termos e qual versao do texto.
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS termos_aceitos_em timestamptz;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS termos_versao text;
