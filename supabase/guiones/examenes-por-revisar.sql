-- Intentos del examen marcados para revisión (épica examen de nivel, historias 5, 6 y 8; AD-43, C7). Se pega en el editor
-- SQL del panel de Supabase, que corre como postgres. Solo lee.
--
-- Al calificar un intento con escritura (o habla), la base lo marca (`review_flag`) con la probabilidad de
-- `exam_settings.review_percent` (20 % al empezar; se cambia con
-- `update public.exam_settings set review_percent = 30;`). Para cada respuesta con IA de los intentos marcados
-- (exámenes y simulacros: `modo` dice cuál es) de los últimos 30 días muestra la tarea, el texto de la persona (en habla, la transcripción
-- de Whisper: el audio ya se borró), los criterios y el comentario de la IA, la nota
-- y con qué modelo y versión del prompt se calificó. Si una nota no cuadra con lo que dice la lista de chequeo,
-- hay que revisar la calibración (subir la versión del prompt y recalibrar con `pnpm examen:calibrar`).

select a.graded_at,
       a.mode as modo,
       a.level,
       a.id as intento,
       an.slot,
       i.prompt ->> 'question' as tarea,
       an.skill as habilidad,
       coalesce(an.transcript, an.answer) as texto,
       an.detail -> 'criteria' as criterios,
       an.detail ->> 'comment' as comentario,
       an.score as nota,
       a.scores ->> 'write' as nota_escritura,
       a.scores ->> 'speak' as nota_habla,
       a.scores ->> 'total' as nota_total,
       a.passed as aprobado,
       an.detail ->> 'model' as modelo,
       an.detail ->> 'version' as version_prompt
from public.exam_attempts a
join public.exam_answers an on an.attempt_id = a.id
join public.exam_items i on i.id = an.item_id
where a.review_flag
  and a.status = 'calificado'
  and an.skill in ('write', 'speak')
  and a.graded_at > now() - interval '30 days'
order by a.graded_at desc, a.id, an.slot;
