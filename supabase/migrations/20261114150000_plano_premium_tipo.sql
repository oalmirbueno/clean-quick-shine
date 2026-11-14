-- Tipo novo de plano de diarista. Fica sozinho neste arquivo porque um valor
-- novo de enum só pode ser usado depois de gravado (migração seguinte).
ALTER TYPE public.pro_plan_type ADD VALUE IF NOT EXISTS 'premium';
