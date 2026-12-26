-- Apelaciones de la nota del examen (épica examen de nivel, historia 10; AD-48). Son dos bloques: se pega y se corre UNO a
-- la vez en el editor SQL del panel de Supabase, que corre como postgres.
--
--   1. Ver las que esperan, con lo que escribió o dijo la persona (en habla, la transcripción: el audio ya se borró).
--   2. Resolver una: marcar la lista de chequeo de cada tarea y escribir una razón, que la persona va a leer.
--
-- No se escribe ninguna nota: sale de las marcas, con la misma fórmula de la calibración, y nunca baja la de la IA. Se
-- aplica sola cuando la persona vuelve a abrir la app; hasta entonces se puede corregir corriendo otra vez el bloque 2.
--
-- La lista de chequeo, en este orden:
--   A  ¿Habla del tema pedido?                        s = sí      n = no
--   B  ¿Da los datos pedidos?                         t = todos   a = algunos    n = ninguno
--   C  ¿Hay palabras en español?                      s = sí      n = no
--   D  ¿Son frases completas (no palabras sueltas)?   s = sí      n = no
--   E  ¿Se entiende todo sin esfuerzo?                s = sí      m = a medias   n = no
--
-- OJO con la C: ahí «s» quiere decir que SÍ hay español, y eso baja la nota.

-- BLOQUE 1: ver las pendientes -------------------------------------------------------------------------------------
-- Una fila por tarea. `resuelta` es una que ya marcaste y la persona aún no ha abierto la app.

select p.attempt_id as intento,
       p.status as estado,
       p.created_at as pedida,
       a.level as nivel,
       p.reason as razon_de_la_persona,
       an.slot as tarea,
       an.skill as habilidad,
       i.prompt ->> 'question' as enunciado,
       i.prompt ->> 'passage' as texto_de_la_tarea,
       case when public.exam_answer_reviewable(an)
         then coalesce(an.transcript, an.answer)
         else '(sin respuesta)' end as respuesta,
       an.score as nota_ia,
       an.detail -> 'criteria' as criterios_ia,
       an.detail ->> 'comment' as comentario_ia,
       case when public.exam_answer_reviewable(an)
         then an.slot || ' A B C D E'
         else '(no se marca)' end as linea_por_llenar,
       p.marks ->> an.slot::text as marcas_puestas
from public.exam_appeals p
join public.exam_attempts a on a.id = p.attempt_id
join public.exam_answers an on an.attempt_id = a.id
join public.exam_items i on i.id = an.item_id
where p.status in ('en_revision', 'resuelta')
  and an.skill = any (p.skills)
order by p.created_at, a.id, an.slot;

-- BLOQUE 2: resolver una -------------------------------------------------------------------------------------------
-- La razón va entre los dos `$razon$`, que no se borran: ahí se pueden usar comillas y apóstrofos (don't).
-- Cambiar el intento, la razón y una línea por tarea: su número y las 5 respuestas (A B C D E). Por ejemplo, la tarea 17
-- con todo bien es: '17 s t n s s'. Las que dicen «(no se marca)» no llevan línea. Si algo no cuadra no guarda nada y
-- dice qué tarea corregir.

do $$
declare
  v_intento text := 'PEGA-AQUI-EL-INTENTO';
  v_razon text := $razon$ESCRIBE-AQUI-TU-RAZON$razon$;
  v_marcas text[] := array[
    '17 A B C D E',
    '18 A B C D E'
  ];
begin
  if v_intento = 'PEGA-AQUI-EL-INTENTO' then
    raise exception 'falta pegar el id del intento';
  end if;
  if v_razon = 'ESCRIBE-AQUI-TU-RAZON' then
    raise exception 'falta escribir tu razón';
  end if;
  perform public.exam_appeal_resolve(
    trim(v_intento)::uuid,
    v_marcas,
    v_razon
  );
end;
$$;

-- La última que resolviste, como quedó.
select attempt_id as intento,
       status as estado,
       marks as marcas,
       answer as razon
from public.exam_appeals
where resolved_at is not null
order by resolved_at desc
limit 1;
