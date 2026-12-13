-- Escritura calificada por IA con calibración (épica examen de nivel, historia 5; AD-42, AD-43, AD-45, AD-46,
-- AD-47, AD-50).
--
-- El examen pide 2 tareas de escritura. La persona escribe texto libre (≤ 1.000 caracteres) que se guarda en el
-- servidor; la función `examen` lo califica respuesta por respuesta con `EXAM_MODEL` y la rúbrica de
-- `supabase/functions/_shared/calificar.ts`, y cobra cada llamada al aparte del intento (`exam_grade_answer`).
-- Cada respuesta se califica una sola vez y su nota (con criterios y comentario en `detail`, que nunca sale a la
-- app) queda guardada.
--
-- Falla de la IA (AD-45): el intento pasa a `pendiente_ia` (`exam_mark_pending_ai`), lo calificado se conserva, el
-- día no se gasta y no se puede empezar otro. `estado` lo vuelve a tomar pasados 5 minutos (`retry_at`). Si la
-- función se queda sin tiempo, devuelve el intento a `enviado` (`exam_release`).
--
-- Calibración (AD-43): `exam_calibration` guarda, por corrida, las 10 respuestas de referencia con la nota de la
-- lista de chequeo de Jhon y la de la IA, para una combinación (nivel, habilidad, modelo, versión del prompt). La
-- vigente es la última corrida cerrada de la combinación; está calibrada si ≥ 8 de 10 caen en la banda de Jhon o
-- en la vecina. Sin calibración vigente de una habilidad con IA y cantidad > 0, el nivel queda cerrado
-- (`not_eligible`, `detalle: 'not_calibrated'`). El intento guarda al empezar el modelo y la versión con que se
-- califica (`grader`): nunca se califica con otra combinación.
--
-- Una muestra (`exam_settings.review_percent`, 20 %) de los intentos calificados con IA queda marcada
-- (`review_flag`) para que Jhon la revise con `supabase/guiones/examenes-por-revisar.sql`.
--
-- Despliegue: esta migración borra y recrea `exam_eligibility`, `exam_status`, `exam_start`, `exam_claim` y
-- `exam_questions`. Va antes que la función `examen` nueva; entre las dos, la vieja puede responder 503 un rato.

-- Ajustes (AD-50) -------------------------------------------------------------------------------------

alter table public.exam_settings
  add column review_percent integer not null default 20 check (review_percent between 0 and 100);

update public.exam_settings set write_count = 2;

-- Banco y respuestas: la escritura no tiene opciones ni clave -------------------------------------------

alter table public.exam_items alter column options drop not null;
alter table public.exam_answers alter column option_order drop not null;

-- Criterios, comentario, modelo y versión de la calificación con IA. Nunca sale a la app.
alter table public.exam_answers add column detail jsonb check (detail is null or jsonb_typeof(detail) = 'object');

-- Intentos: con qué se califica, cuándo reintentar y si va a revisión ---------------------------------------

alter table public.exam_attempts
  -- { write: { model, version } } fijado al empezar (la historia 6 agrega speak).
  add column grader jsonb check (grader is null or jsonb_typeof(grader) = 'object'),
  -- Un `pendiente_ia` se vuelve a tomar desde esta hora.
  add column retry_at timestamptz,
  add column review_flag boolean not null default false;

-- Calibración (AD-43) ---------------------------------------------------------------------------------

-- Una fila por respuesta de referencia y corrida. `marks` son las 5 respuestas de la lista de chequeo («s t n s
-- s»); `reference_score`, su nota con la fórmula fija; `ai_score`, la de la IA con la combinación de la corrida.
create table public.exam_calibration (
  id uuid primary key default gen_random_uuid(),
  run_id uuid not null,
  level text not null check (level in ('A1', 'A2', 'B1', 'B2', 'C1', 'C2')),
  skill text not null check (skill in ('write', 'speak')),
  model text not null check (char_length(model) between 1 and 200),
  prompt_version text not null check (char_length(prompt_version) between 1 and 50),
  slot integer not null check (slot between 1 and 10),
  item_key text not null,
  answer text not null check (char_length(answer) between 1 and 1000),
  marks text not null check (marks ~ '^[sn] [tan] [sn] [sn] [smn]$'),
  reference_score integer not null check (reference_score between 0 and 100),
  ai_score integer not null check (ai_score between 0 and 100),
  ai_detail jsonb,
  -- En la banda de Jhon o en la vecina (5 bandas de 20 puntos).
  within_band boolean generated always as (
    abs(least(4, reference_score / 20) - least(4, ai_score / 20)) <= 1) stored,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  closed_at timestamptz,
  unique (run_id, slot)
);

create index exam_calibration_combo on public.exam_calibration (level, skill, model, prompt_version, closed_at desc);

alter table public.exam_calibration enable row level security;
revoke all on table public.exam_calibration from public, anon, authenticated;

-- ¿Es publicadora la cuenta? Lee el rol por id (`content_role()` usa `auth.uid()`, nulo con service_role).
create function public.exam_is_publisher(p_user uuid) returns boolean
  language sql
  stable
  security definer
  set search_path = ''
as $$
  select coalesce((select p.role::text = 'publisher' from public.profiles p where p.id = p_user), false)
$$;

-- ¿Está calibrada la combinación? Mira solo la última corrida cerrada: 10 respuestas y ≥ 8 en banda.
create function public.exam_calibrated(p_level text, p_skill text, p_model text, p_version text)
  returns boolean
  language sql
  stable
  security definer
  set search_path = ''
as $$
  with ultima as (
    select c.run_id from public.exam_calibration c
    where c.level = p_level and c.skill = p_skill and c.model = p_model and c.prompt_version = p_version
      and c.closed_at is not null
    order by c.closed_at desc, c.run_id
    limit 1
  )
  select coalesce((
    select count(*) = 10 and count(*) filter (where c.within_band) >= 8
    from public.exam_calibration c where c.run_id = (select u.run_id from ultima u)
  ), false)
$$;

-- Las tareas vigentes de escritura o habla del examen de un nivel ({ id, question, passage? }), por id. Las usa
-- la calibración (solo publicadores, por la función).
create function public.exam_ai_tasks(p_level text, p_skill text) returns jsonb
  language sql
  stable
  security definer
  set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
      'id', v.item_key, 'question', v.prompt -> 'question', 'passage', v.prompt -> 'passage')) order by v.item_key),
    '[]'::jsonb)
  from (
    select distinct on (i.item_key) i.item_key, i.prompt
    from public.exam_items i
    where i.level = p_level and i.skill = p_skill and i.kind = 'examen' and p_skill in ('write', 'speak')
    order by i.item_key, i.version desc
  ) v
$$;

-- Guarda (o reemplaza, para retomar) la respuesta `p_slot` de una corrida abierta. Todas las filas de una
-- corrida son de la misma combinación. Devuelve { ok, within_band } o { error: 'invalid' | 'forbidden' }.
create function public.exam_calibration_record(
  p_user uuid, p_run uuid, p_level text, p_skill text, p_model text, p_version text, p_slot integer,
  p_item_key text, p_answer text, p_marks text, p_reference integer, p_ai_score integer, p_detail jsonb
) returns jsonb
  language plpgsql
  security definer
  set search_path = ''
as $$
declare
  v_other public.exam_calibration;
  v_within boolean;
begin
  if not public.exam_is_publisher(p_user) then
    return jsonb_build_object('error', 'forbidden');
  end if;
  perform pg_advisory_xact_lock(hashtextextended('exam_calibration:' || p_run::text, 0));
  select * into v_other from public.exam_calibration c where c.run_id = p_run limit 1;
  if v_other.id is not null and (v_other.closed_at is not null or v_other.level <> p_level
    or v_other.skill <> p_skill or v_other.model <> p_model or v_other.prompt_version <> p_version) then
    return jsonb_build_object('error', 'invalid', 'detalle', 'corrida');
  end if;
  insert into public.exam_calibration (run_id, level, skill, model, prompt_version, slot, item_key, answer, marks,
    reference_score, ai_score, ai_detail, created_by)
  values (p_run, p_level, p_skill, p_model, p_version, p_slot, p_item_key, p_answer, p_marks, p_reference,
    p_ai_score, p_detail, p_user)
  on conflict (run_id, slot) do update
    set item_key = excluded.item_key, answer = excluded.answer, marks = excluded.marks,
      reference_score = excluded.reference_score, ai_score = excluded.ai_score, ai_detail = excluded.ai_detail,
      created_by = excluded.created_by, created_at = now()
  returning within_band into v_within;
  return jsonb_build_object('ok', true, 'within_band', v_within);
end;
$$;

-- Cierra una corrida de 10 respuestas y dice si queda calibrada: desde ahí es la vigente de su combinación.
-- Cerrar otra vez devuelve lo mismo. Devuelve { level, skill, model, version, matches, total, calibrated } o
-- { error: 'invalid' | 'forbidden' }.
create function public.exam_calibration_close(p_user uuid, p_run uuid) returns jsonb
  language plpgsql
  security definer
  set search_path = ''
as $$
declare
  v_row public.exam_calibration;
  v_total integer;
  v_matches integer;
begin
  if not public.exam_is_publisher(p_user) then
    return jsonb_build_object('error', 'forbidden');
  end if;
  perform pg_advisory_xact_lock(hashtextextended('exam_calibration:' || p_run::text, 0));
  select count(*), count(*) filter (where c.within_band) into v_total, v_matches
  from public.exam_calibration c where c.run_id = p_run;
  if v_total <> 10 then
    return jsonb_build_object('error', 'invalid', 'detalle', 'incompleta', 'total', v_total);
  end if;
  update public.exam_calibration set closed_at = clock_timestamp() where run_id = p_run and closed_at is null;
  select * into v_row from public.exam_calibration c where c.run_id = p_run limit 1;
  return jsonb_build_object(
    'level', v_row.level, 'skill', v_row.skill, 'model', v_row.model, 'version', v_row.prompt_version,
    'matches', v_matches, 'total', v_total, 'calibrated', v_matches >= 8,
    'vigente', public.exam_calibrated(v_row.level, v_row.skill, v_row.model, v_row.prompt_version));
end;
$$;

-- Firmas viejas ----------------------------------------------------------------------------------------

drop function public.exam_eligibility(uuid, text);
drop function public.exam_status(uuid, text);
drop function public.exam_start(uuid, text);
drop function public.exam_claim(uuid);
drop function public.exam_questions(uuid);

-- ¿Puede la cuenta empezar un intento ahora con esta combinación de calificación (`p_grader`)? Devuelve el
-- nivel y, si no puede, por qué. No toma el candado. Orden: nivel (C2 aprobado), intento en curso (también un
-- `pendiente_ia`), día gastado, banco suficiente, calibración vigente de cada habilidad con IA y cantidad > 0.
create function public.exam_eligibility(p_user uuid, p_mode text, p_grader jsonb default null) returns jsonb
  language plpgsql
  stable
  security definer
  set search_path = ''
as $$
declare
  v_level text := public.exam_current_level(p_user);
  v_settings jsonb := public.exam_settings_json();
  v_used date;
  v_skill text;
  v_count integer;
begin
  if public.exam_c2_passed(p_user) then
    return jsonb_build_object('level', v_level, 'blocked', 'not_eligible', 'detalle', 'c2');
  end if;
  if exists (
    select 1 from public.exam_attempts a
    where a.user_id = p_user and a.mode = p_mode and a.status <> 'calificado'
  ) then
    return jsonb_build_object('level', v_level, 'blocked', 'attempt_open');
  end if;
  if p_mode = 'examen' then
    select a.day into v_used
    from public.exam_attempts a
    where a.user_id = p_user and a.mode = 'examen' and a.status = 'calificado'
      and a.day = public.exam_today()
    limit 1;
    if v_used is not null then
      return jsonb_build_object('level', v_level, 'blocked', 'attempt_used',
        'reopens_at', public.exam_reopens_at(v_used));
    end if;
  end if;
  for v_skill in select unnest(array['read', 'listen', 'write', 'speak']) loop
    v_count := (v_settings -> v_skill ->> 'count')::integer;
    if v_count > 0 and (
      select count(distinct i.item_key) from public.exam_items i
      where i.level = v_level and i.kind = p_mode and i.skill = v_skill
    ) < v_count then
      return jsonb_build_object('level', v_level, 'blocked', 'not_eligible', 'detalle', 'sin_banco');
    end if;
  end loop;
  for v_skill in select unnest(array['write', 'speak']) loop
    if (v_settings -> v_skill ->> 'count')::integer > 0 and not public.exam_calibrated(
      v_level, v_skill, p_grader -> v_skill ->> 'model', p_grader -> v_skill ->> 'version') then
      return jsonb_build_object('level', v_level, 'blocked', 'not_eligible', 'detalle', 'not_calibrated');
    end if;
  end loop;
  return jsonb_build_object('level', v_level, 'blocked', null);
end;
$$;

-- Las preguntas de un intento como las ve la persona: enunciado, textos de las opciones en el orden barajado y
-- la posición elegida; en escritura, sin opciones y con el texto guardado. Sin clave ni ids.
create function public.exam_questions(p_attempt uuid) returns jsonb
  language sql
  stable
  security definer
  set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
      'slot', a.slot,
      'skill', a.skill,
      'passage', i.prompt -> 'passage',
      'question', i.prompt -> 'question',
      'options', case when a.option_order is null then '[]'::jsonb else (
        select jsonb_agg((
          select o ->> 'text' from jsonb_array_elements(i.options) o where o ->> 'id' = ord.id
        ) order by ord.n)
        from jsonb_array_elements_text(a.option_order) with ordinality as ord(id, n)
      ) end,
      'answer', case when a.option_order is null then null else (
        select (ord.n - 1)::integer
        from jsonb_array_elements_text(a.option_order) with ordinality as ord(id, n)
        where ord.id = a.answer
      ) end,
      'text', case when a.skill = 'write' then a.answer end
    ) order by a.slot), '[]'::jsonb)
  from public.exam_answers a
  join public.exam_items i on i.id = a.item_id
  where a.attempt_id = p_attempt
$$;

-- `estado`: como en 20261214, con la combinación actual para la elegibilidad. `pending` también lista los
-- `pendiente_ia` cuyo plazo de reintento ya pasó.
create function public.exam_status(p_user uuid, p_mode text default 'examen', p_grader jsonb default null)
  returns jsonb
  language plpgsql
  security definer
  set search_path = ''
as $$
declare
  v_elig jsonb;
  v_open public.exam_attempts;
  v_last public.exam_attempts;
  v_settings jsonb := public.exam_settings_json();
begin
  perform pg_advisory_xact_lock(hashtextextended(p_user::text, 0));
  perform public.exam_expire(p_user);
  v_elig := public.exam_eligibility(p_user, p_mode, p_grader);

  select * into v_open from public.exam_attempts a
  where a.user_id = p_user and a.mode = p_mode and a.status <> 'calificado'
  limit 1;
  -- El último calificado hoy en Bogotá, aunque haya empezado ayer (enviado o vencido tras la medianoche).
  select * into v_last from public.exam_attempts a
  where a.user_id = p_user and a.mode = p_mode and a.status = 'calificado'
    and (a.day = public.exam_today()
      or (a.graded_at at time zone 'America/Bogota')::date = public.exam_today())
  order by a.graded_at desc
  limit 1;

  return jsonb_build_object(
    'level', v_elig ->> 'level',
    'can_start', v_elig -> 'blocked' = 'null'::jsonb,
    'blocked', v_elig -> 'blocked',
    'detalle', v_elig -> 'detalle',
    'reopens_at', v_elig -> 'reopens_at',
    'attempt', case when v_open.id is null then null else jsonb_build_object(
      'id', v_open.id,
      'status', v_open.status,
      'level', v_open.level,
      'started_at', v_open.started_at,
      'questions', case when v_open.status = 'abierto' then public.exam_questions(v_open.id) else '[]'::jsonb end
    ) end,
    'result', case when v_last.id is null then null else jsonb_build_object(
      'attempt_id', v_last.id,
      'level', v_last.level,
      'passed', v_last.passed,
      'scores', v_last.scores
    ) end,
    'sections', (
      select coalesce(jsonb_agg(jsonb_build_object(
          'skill', s, 'count', (v_settings -> s ->> 'count')::integer,
          'minutes', (v_settings -> s ->> 'minutes')::integer) order by n), '[]'::jsonb)
      from unnest(array['read', 'listen', 'write', 'speak']) with ordinality as k(s, n)
      where (v_settings -> s ->> 'count')::integer > 0
    ),
    'pending', (
      select coalesce(jsonb_agg(a.id), '[]'::jsonb) from public.exam_attempts a
      where a.user_id = p_user
        and (a.status in ('enviado', 'vencido')
          or (a.status = 'calificando' and a.lease_until < now())
          or (a.status = 'pendiente_ia' and a.retry_at <= now()))
    )
  );
end;
$$;

-- `empezar`: el de 20261215 con la combinación de calificación: la elegibilidad exige su calibración y el intento
-- la guarda (`grader`) si tiene habilidades con IA. La escritura no tiene opciones que barajar.
create function public.exam_start(p_user uuid, p_mode text default 'examen', p_grader jsonb default null)
  returns jsonb
  language plpgsql
  security definer
  set search_path = ''
as $$
declare
  v_elig jsonb;
  v_level text;
  v_settings jsonb := public.exam_settings_json();
  v_attempt uuid;
  v_skill text;
  v_count integer;
  v_slot integer := 0;
  v_item record;
  v_hold uuid;
  v_take jsonb;
  v_ai boolean;
begin
  if p_mode is distinct from 'examen' then
    return jsonb_build_object('error', 'invalid');
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_user::text, 0));
  perform public.exam_expire(p_user);
  if not public.feature_enabled_for('curriculo_nuevo', p_user) then
    return jsonb_build_object('error', 'flag_off');
  end if;
  v_elig := public.exam_eligibility(p_user, p_mode, p_grader);
  if v_elig -> 'blocked' <> 'null'::jsonb then
    return jsonb_strip_nulls(jsonb_build_object(
      'error', v_elig ->> 'blocked', 'detalle', v_elig -> 'detalle', 'reopens_at', v_elig -> 'reopens_at'));
  end if;
  v_level := v_elig ->> 'level';
  v_ai := (v_settings -> 'write' ->> 'count')::integer + (v_settings -> 'speak' ->> 'count')::integer > 0;

  -- Con escritura o habla, aparta el costo de la IA de la reserva del examen (AD-46) y lo liga al intento. Sin
  -- cupo no guarda nada. Va después de la elegibilidad: un intento que no puede empezar no aparta.
  if v_ai then
    v_take := public.ai_take(p_user, 'examen', (select s.ai_hold_neurons from public.exam_settings s));
    if (v_take ->> 'ok')::boolean is not true then
      return jsonb_build_object('error', 'quota');
    end if;
    v_hold := (v_take ->> 'hold_id')::uuid;
  end if;

  insert into public.exam_attempts (user_id, mode, level, settings, day, data_epoch, ai_hold_id, grader)
  values (p_user, p_mode, v_level, v_settings, public.exam_today(),
    coalesce((select d.epoch from public.data_epoch d), 1), v_hold, case when v_ai then p_grader end)
  returning id into v_attempt;

  for v_skill in select unnest(array['read', 'listen', 'write', 'speak']) loop
    v_count := (v_settings -> v_skill ->> 'count')::integer;
    continue when v_count = 0;
    -- Versión vigente de cada pregunta; primero las que la persona no ha visto en ningún intento.
    for v_item in
      with vigentes as (
        select distinct on (i.item_key) i.id, i.item_key, i.version, i.options
        from public.exam_items i
        where i.level = v_level and i.kind = p_mode and i.skill = v_skill
        order by i.item_key, i.version desc
      ), vistas as (
        select distinct it.item_key
        from public.exam_answers an
        join public.exam_attempts t on t.id = an.attempt_id
        join public.exam_items it on it.id = an.item_id
        where t.user_id = p_user and t.id <> v_attempt
      )
      select v.id, v.version, v.options from vigentes v
      order by (v.item_key in (select item_key from vistas)), random()
      limit v_count
    loop
      v_slot := v_slot + 1;
      insert into public.exam_answers (attempt_id, slot, skill, item_id, item_version, option_order)
      values (v_attempt, v_slot, v_skill, v_item.id, v_item.version, case
        when v_skill in ('read', 'listen') then (
          select jsonb_agg(o ->> 'id' order by random()) from jsonb_array_elements(v_item.options) o)
        end);
    end loop;
  end loop;

  return jsonb_build_object('attempt_id', v_attempt);
end;
$$;

-- `responder` en escritura: guarda el texto (≤ 1.000 caracteres) de un slot de escritura de un intento abierto
-- de hoy. Solo espacios = vacía (se guarda null). Se puede cambiar mientras siga abierto.
create function public.exam_answer_text(p_user uuid, p_attempt uuid, p_slot integer, p_text text)
  returns jsonb
  language plpgsql
  security definer
  set search_path = ''
as $$
begin
  perform pg_advisory_xact_lock(hashtextextended(p_user::text, 0));
  perform public.exam_expire(p_user);
  if not exists (
    select 1 from public.exam_attempts a
    where a.id = p_attempt and a.user_id = p_user and a.status = 'abierto'
  ) then
    return jsonb_build_object('error', 'invalid', 'detalle', 'cerrado');
  end if;
  if char_length(coalesce(p_text, '')) > 1000 or not exists (
    select 1 from public.exam_answers an where an.attempt_id = p_attempt and an.slot = p_slot and an.skill = 'write'
  ) then
    return jsonb_build_object('error', 'invalid');
  end if;
  update public.exam_answers
  set answer = case when coalesce(p_text, '') ~ '^\s*$' then null else p_text end, answered_at = now()
  where attempt_id = p_attempt and slot = p_slot;
  return jsonb_build_object('ok', true);
end;
$$;

-- Toma el arriendo (120 s) para calificar un intento enviado o vencido, en calificación con el arriendo vencido o
-- `pendiente_ia` con el plazo de reintento cumplido. Califica por clave lectura y escucha sin nota (una sola vez)
-- y devuelve el arriendo, los ajustes, la combinación de calificación y cada slot con su nota; los de escritura,
-- con su texto y enunciado. Sin arriendo devuelve { error: 'not_claimable' }.
create function public.exam_claim(p_attempt uuid) returns jsonb
  language plpgsql
  security definer
  set search_path = ''
as $$
declare
  v_user uuid;
  v_lease uuid := gen_random_uuid();
  v_row public.exam_attempts;
begin
  select a.user_id into v_user from public.exam_attempts a where a.id = p_attempt;
  if v_user is null then
    return jsonb_build_object('error', 'not_claimable');
  end if;
  perform pg_advisory_xact_lock(hashtextextended(v_user::text, 0));
  perform public.exam_expire(v_user);
  update public.exam_attempts
  set status = 'calificando', lease_token = v_lease, lease_until = now() + interval '120 seconds', retry_at = null
  where id = p_attempt
    and (status in ('enviado', 'vencido')
      or (status = 'calificando' and lease_until < now())
      or (status = 'pendiente_ia' and retry_at <= now()))
  returning * into v_row;
  if v_row.id is null then
    return jsonb_build_object('error', 'not_claimable');
  end if;

  update public.exam_answers an
  set score = case when an.answer is not null and an.answer = k.correct_option then 100 else 0 end
  from public.exam_item_keys k
  where an.attempt_id = p_attempt and an.score is null
    and an.skill in ('read', 'listen') and k.item_id = an.item_id;

  return jsonb_build_object(
    'lease', v_lease,
    'level', v_row.level,
    'mode', v_row.mode,
    'settings', v_row.settings,
    'grader', v_row.grader,
    'answers', (
      select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
          'slot', an.slot, 'skill', an.skill, 'score', an.score,
          'text', case when an.skill = 'write' and an.score is null then coalesce(an.answer, '') end,
          'question', case when an.skill = 'write' and an.score is null then i.prompt -> 'question' end,
          'passage', case when an.skill = 'write' and an.score is null then i.prompt -> 'passage' end))
        || jsonb_build_object('score', an.score)
        order by an.slot), '[]'::jsonb)
      from public.exam_answers an
      join public.exam_items i on i.id = an.item_id
      where an.attempt_id = p_attempt
    )
  );
end;
$$;

-- Guarda la nota de una respuesta de escritura o habla, una sola vez, con el arriendo vigente, y cobra al aparte
-- del intento lo que costó (`p_usage`, en la forma de `ai_neurons`). Devuelve { ok } o { error: 'lease' |
-- 'graded' }.
create function public.exam_grade_answer(
  p_attempt uuid, p_slot integer, p_score integer, p_detail jsonb, p_usage jsonb, p_lease uuid
) returns jsonb
  language plpgsql
  security definer
  set search_path = ''
as $$
declare
  v_user uuid;
  v_row public.exam_attempts;
begin
  select a.user_id into v_user from public.exam_attempts a where a.id = p_attempt;
  if v_user is null then
    return jsonb_build_object('error', 'lease');
  end if;
  perform pg_advisory_xact_lock(hashtextextended(v_user::text, 0));
  if p_score is null or p_score < 0 or p_score > 100
    or (p_detail is not null and jsonb_typeof(p_detail) <> 'object') then
    raise exception 'nota inválida' using errcode = '22023';
  end if;
  select * into v_row from public.exam_attempts a
  where a.id = p_attempt and a.status = 'calificando' and a.lease_token = p_lease;
  if v_row.id is null then
    return jsonb_build_object('error', 'lease');
  end if;
  update public.exam_answers
  set score = p_score, detail = p_detail
  where attempt_id = p_attempt and slot = p_slot and skill in ('write', 'speak') and score is null;
  if not found then
    return jsonb_build_object('error', 'graded');
  end if;
  if v_row.ai_hold_id is not null and p_usage is not null then
    perform public.ai_charge(v_row.ai_hold_id, p_usage);
  end if;
  return jsonb_build_object('ok', true);
end;
$$;

-- Tiempo agotado en la función: el intento vuelve a `enviado` sin perder lo calificado. Devuelve { ok } o
-- { error: 'lease' }.
create function public.exam_release(p_attempt uuid, p_lease uuid) returns jsonb
  language plpgsql
  security definer
  set search_path = ''
as $$
declare
  v_user uuid;
begin
  select a.user_id into v_user from public.exam_attempts a where a.id = p_attempt;
  if v_user is null then
    return jsonb_build_object('error', 'lease');
  end if;
  perform pg_advisory_xact_lock(hashtextextended(v_user::text, 0));
  update public.exam_attempts
  set status = 'enviado', lease_token = null, lease_until = null
  where id = p_attempt and status = 'calificando' and lease_token = p_lease;
  if not found then
    return jsonb_build_object('error', 'lease');
  end if;
  return jsonb_build_object('ok', true);
end;
$$;

-- Falla de la IA (AD-45): el intento queda `pendiente_ia` y se reintenta desde dentro de 5 minutos; lo calificado
-- se conserva y el día no se gasta. Cobra al aparte lo que alcanzó a costar la llamada fallida (`p_usage`).
-- Devuelve { ok } o { error: 'lease' }.
create function public.exam_mark_pending_ai(p_attempt uuid, p_lease uuid, p_usage jsonb default null)
  returns jsonb
  language plpgsql
  security definer
  set search_path = ''
as $$
declare
  v_user uuid;
  v_row public.exam_attempts;
begin
  select a.user_id into v_user from public.exam_attempts a where a.id = p_attempt;
  if v_user is null then
    return jsonb_build_object('error', 'lease');
  end if;
  perform pg_advisory_xact_lock(hashtextextended(v_user::text, 0));
  update public.exam_attempts
  set status = 'pendiente_ia', lease_token = null, lease_until = null, retry_at = now() + interval '5 minutes'
  where id = p_attempt and status = 'calificando' and lease_token = p_lease
  returning * into v_row;
  if v_row.id is null then
    return jsonb_build_object('error', 'lease');
  end if;
  if v_row.ai_hold_id is not null and p_usage is not null then
    perform public.ai_charge(v_row.ai_hold_id, p_usage);
  end if;
  return jsonb_build_object('ok', true);
end;
$$;

-- ¿Queda cupo en el aparte del intento? Lo usado < lo apartado. Sin aparte, no hay cupo.
create function public.exam_ai_room(p_attempt uuid) returns boolean
  language sql
  stable
  security definer
  set search_path = ''
as $$
  select coalesce((
    select u.used < u.held
    from public.exam_attempts a join public.ai_usage u on u.id = a.ai_hold_id
    where a.id = p_attempt
  ), false)
$$;

-- `exam_finalize` de 20261215: además exige nota en cada respuesta de escritura o habla y, si el intento tiene
-- habilidades con IA, lo marca para revisión con la probabilidad de `exam_settings.review_percent`.
create or replace function public.exam_finalize(p_attempt uuid, p_scores jsonb, p_passed boolean, p_lease uuid)
  returns jsonb
  language plpgsql
  security definer
  set search_path = ''
as $$
declare
  v_user uuid;
  v_row public.exam_attempts;
  v_reset timestamptz;
  v_epoch integer := coalesce((select d.epoch from public.data_epoch d), 1);
  v_events boolean := false;
  v_ai boolean;
begin
  select a.user_id into v_user from public.exam_attempts a where a.id = p_attempt;
  if v_user is null then
    return jsonb_build_object('error', 'lease');
  end if;
  perform pg_advisory_xact_lock(hashtextextended(v_user::text, 0));
  if p_passed is null or jsonb_typeof(p_scores) is distinct from 'object'
    or jsonb_typeof(p_scores -> 'total') is distinct from 'number' then
    raise exception 'nota inválida' using errcode = '22023';
  end if;
  -- Nunca se finaliza con una respuesta de IA sin nota (AD-39: cada respuesta se califica y queda guardada).
  if exists (
    select 1 from public.exam_answers an
    where an.attempt_id = p_attempt and an.skill in ('write', 'speak') and an.score is null
  ) then
    return jsonb_build_object('error', 'ungraded');
  end if;
  v_ai := exists (select 1 from public.exam_answers an where an.attempt_id = p_attempt and an.skill in ('write', 'speak'));
  update public.exam_attempts
  set status = 'calificado', scores = p_scores, passed = p_passed, graded_at = now(),
    lease_token = null, lease_until = null,
    review_flag = v_ai and random() * 100 < (select s.review_percent from public.exam_settings s)
  where id = p_attempt and status = 'calificando' and lease_token = p_lease
  returning * into v_row;
  if v_row.id is null then
    return jsonb_build_object('error', 'lease');
  end if;

  -- Libera lo apartado que no se usó: el aparte queda en la suma de sus cargos (AD-46).
  if v_row.ai_hold_id is not null then
    perform public.ai_settle(v_user, v_row.ai_hold_id, '{}'::jsonb);
  end if;

  select p.progress_reset_at into v_reset from public.profiles p where p.id = v_user;
  -- Empezado antes del último reinicio o en otra época: se califica sin escribir eventos (AD-40).
  if (v_reset is null or v_row.started_at > v_reset) and v_row.data_epoch = v_epoch then
    begin
      perform public.insert_server_event(
        v_user,
        'server.exam_attempt@1',
        jsonb_build_object(
          'attempt_id', v_row.id, 'level', v_row.level, 'modo', v_row.mode, 'revision', 1,
          'scores', p_scores, 'passed', p_passed),
        now(),
        public.exam_attempt_event_id(v_row.id, 1)
      );
      if p_passed and v_row.mode = 'examen' then
        perform public.insert_server_event(
          v_user,
          'server.level_passed@1',
          jsonb_build_object('level', v_row.level, 'attempt_id', v_row.id),
          now(),
          public.exam_level_passed_id(v_user, v_row.level)
        );
      end if;
      v_events := true;
    exception when sqlstate 'PT409' then
      v_events := false;
    end;
  end if;
  return jsonb_build_object('ok', true, 'events', v_events);
end;
$$;

-- Carga del banco (AD-47) --------------------------------------------------------------------------------

-- La de 20261214 con escritura y habla: `{ id, version, level, skill: 'write' | 'speak', kind, passage?,
-- question }`, sin opciones ni clave. Lectura y escucha, igual que antes.
create or replace function public.exam_load_bank(p_bank jsonb) returns jsonb
  language plpgsql
  security definer
  set search_path = ''
as $$
declare
  v_item jsonb;
  v_key text;
  v_version integer;
  v_prompt jsonb;
  v_options jsonb;
  v_answer text;
  v_ai boolean;
  v_existing public.exam_items;
  v_id uuid;
  v_new integer := 0;
  v_same integer := 0;
  v_settings jsonb := public.exam_settings_json();
  v_bad record;
begin
  if public.content_role() is distinct from 'publisher' then
    raise exception 'solo un publicador carga el banco del examen' using errcode = '42501';
  end if;
  if jsonb_typeof(p_bank -> 'items') is distinct from 'array' or jsonb_array_length(p_bank -> 'items') = 0 then
    raise exception 'el banco no trae preguntas' using errcode = '22023';
  end if;

  for v_item in select value from jsonb_array_elements(p_bank -> 'items') loop
    v_key := v_item ->> 'id';
    if jsonb_typeof(v_item -> 'version') is distinct from 'number' then
      raise exception 'la pregunta % no tiene versión', coalesce(v_key, '?') using errcode = '22023';
    end if;
    v_version := (v_item ->> 'version')::integer;
    v_ai := v_item ->> 'skill' in ('write', 'speak');
    v_options := case when v_ai then null else v_item -> 'options' end;
    v_answer := case when v_ai then null else v_item ->> 'answer' end;
    if v_key is null or jsonb_typeof(v_item -> 'question') is distinct from 'string'
      or coalesce(v_item ->> 'kind', '') not in ('examen', 'simulacro')
      or coalesce(v_item ->> 'skill', '') not in ('read', 'listen', 'write', 'speak')
      or coalesce(v_item ->> 'level', '') not in ('A1', 'A2', 'B1', 'B2', 'C1', 'C2')
      or (v_item ? 'passage' and jsonb_typeof(v_item -> 'passage') is distinct from 'string') then
      raise exception 'la pregunta % no tiene la forma esperada', coalesce(v_key, '?') using errcode = '22023';
    end if;
    -- Escritura y habla: tarea abierta, sin opciones ni clave.
    if v_ai and (v_item ? 'options' or v_item ? 'answer') then
      raise exception 'la tarea % no lleva opciones ni clave', v_key using errcode = '22023';
    end if;
    if not v_ai and (
      jsonb_typeof(v_options) is distinct from 'array' or jsonb_array_length(v_options) < 2
      or exists (
        select 1 from jsonb_array_elements(v_options) o
        where jsonb_typeof(o -> 'id') is distinct from 'string' or jsonb_typeof(o -> 'text') is distinct from 'string'
      )
      or (select count(distinct o ->> 'id') from jsonb_array_elements(v_options) o) <> jsonb_array_length(v_options)
      or not exists (select 1 from jsonb_array_elements(v_options) o where o ->> 'id' = v_answer)) then
      raise exception 'la pregunta % no tiene la forma esperada', v_key using errcode = '22023';
    end if;
    v_prompt := jsonb_strip_nulls(jsonb_build_object('passage', v_item -> 'passage', 'question', v_item -> 'question'));

    select * into v_existing from public.exam_items i where i.item_key = v_key and i.version = v_version;
    if v_existing.id is not null then
      if v_existing.prompt <> v_prompt or v_existing.options is distinct from v_options
        or v_existing.level <> v_item ->> 'level' or v_existing.skill <> v_item ->> 'skill'
        or v_existing.kind <> v_item ->> 'kind'
        or (select k.correct_option from public.exam_item_keys k where k.item_id = v_existing.id)
          is distinct from v_answer then
        raise exception 'la pregunta % versión % ya está cargada con otro contenido: sube la versión', v_key, v_version
          using errcode = '23505';
      end if;
      v_same := v_same + 1;
      continue;
    end if;
    insert into public.exam_items (item_key, version, level, skill, kind, prompt, options)
    values (v_key, v_version, v_item ->> 'level', v_item ->> 'skill', v_item ->> 'kind', v_prompt, v_options)
    returning id into v_id;
    if not v_ai then
      insert into public.exam_item_keys (item_id, correct_option) values (v_id, v_answer);
    end if;
    v_new := v_new + 1;
  end loop;

  -- Cruce: una misma pregunta (id o enunciado) no puede estar en examen y en simulacro.
  if exists (
    select 1 from public.exam_items a join public.exam_items b
      on a.kind = 'examen' and b.kind = 'simulacro'
      and (a.item_key = b.item_key or a.prompt -> 'question' = b.prompt -> 'question' and a.prompt -> 'passage' is not distinct from b.prompt -> 'passage')
  ) then
    raise exception 'hay preguntas que están a la vez en examen y en simulacro' using errcode = '23514';
  end if;

  -- Al menos 3 veces lo que pide un intento, por nivel y tipo con preguntas y habilidad con cantidad > 0.
  select g.level, g.kind, s.skill, s.needed,
    (select count(distinct i.item_key) from public.exam_items i
      where i.level = g.level and i.kind = g.kind and i.skill = s.skill) as have
  into v_bad
  from (select distinct i.level, i.kind from public.exam_items i) g
  cross join lateral (
    select k.skill, 3 * (v_settings -> k.skill ->> 'count')::integer as needed
    from unnest(array['read', 'listen', 'write', 'speak']) as k(skill)
    where (v_settings -> k.skill ->> 'count')::integer > 0
  ) s
  where (select count(distinct i.item_key) from public.exam_items i
      where i.level = g.level and i.kind = g.kind and i.skill = s.skill) < s.needed
  order by g.level, g.kind, s.skill
  limit 1;
  if found then
    raise exception 'banco corto: % % % tiene % preguntas y necesita al menos %',
      v_bad.level, v_bad.kind, v_bad.skill, v_bad.have, v_bad.needed using errcode = '23514';
  end if;

  return jsonb_build_object(
    'nuevas', v_new,
    'sin_cambios', v_same,
    'por_nivel', (
      select coalesce(jsonb_object_agg(t.clave, t.n), '{}'::jsonb) from (
        select i.level || ' ' || i.kind || ' ' || i.skill as clave, count(distinct i.item_key) as n
        from public.exam_items i group by i.level, i.kind, i.skill
      ) t
    )
  );
end;
$$;

-- Permisos ------------------------------------------------------------------------------------------------

-- Todo lo nuevo y lo recreado, solo para service_role (la función `examen`). `exam_load_bank` conserva sus
-- permisos (`create or replace`): la ejecuta la sesión de un publicador.
revoke all on function public.exam_is_publisher(uuid) from public, anon, authenticated;
revoke all on function public.exam_calibrated(text, text, text, text) from public, anon, authenticated;
revoke all on function public.exam_ai_tasks(text, text) from public, anon, authenticated;
revoke all on function public.exam_calibration_record(uuid, uuid, text, text, text, text, integer, text, text, text, integer, integer, jsonb) from public, anon, authenticated;
revoke all on function public.exam_calibration_close(uuid, uuid) from public, anon, authenticated;
revoke all on function public.exam_eligibility(uuid, text, jsonb) from public, anon, authenticated;
revoke all on function public.exam_questions(uuid) from public, anon, authenticated;
revoke all on function public.exam_status(uuid, text, jsonb) from public, anon, authenticated;
revoke all on function public.exam_start(uuid, text, jsonb) from public, anon, authenticated;
revoke all on function public.exam_answer_text(uuid, uuid, integer, text) from public, anon, authenticated;
revoke all on function public.exam_claim(uuid) from public, anon, authenticated;
revoke all on function public.exam_grade_answer(uuid, integer, integer, jsonb, jsonb, uuid) from public, anon, authenticated;
revoke all on function public.exam_release(uuid, uuid) from public, anon, authenticated;
revoke all on function public.exam_mark_pending_ai(uuid, uuid, jsonb) from public, anon, authenticated;
revoke all on function public.exam_ai_room(uuid) from public, anon, authenticated;

grant execute on function public.exam_is_publisher(uuid) to service_role;
grant execute on function public.exam_calibrated(text, text, text, text) to service_role;
grant execute on function public.exam_ai_tasks(text, text) to service_role;
grant execute on function public.exam_calibration_record(uuid, uuid, text, text, text, text, integer, text, text, text, integer, integer, jsonb) to service_role;
grant execute on function public.exam_calibration_close(uuid, uuid) to service_role;
grant execute on function public.exam_eligibility(uuid, text, jsonb) to service_role;
grant execute on function public.exam_questions(uuid) to service_role;
grant execute on function public.exam_status(uuid, text, jsonb) to service_role;
grant execute on function public.exam_start(uuid, text, jsonb) to service_role;
grant execute on function public.exam_answer_text(uuid, uuid, integer, text) to service_role;
grant execute on function public.exam_claim(uuid) to service_role;
grant execute on function public.exam_grade_answer(uuid, integer, integer, jsonb, jsonb, uuid) to service_role;
grant execute on function public.exam_release(uuid, uuid) to service_role;
grant execute on function public.exam_mark_pending_ai(uuid, uuid, jsonb) to service_role;
grant execute on function public.exam_ai_room(uuid) to service_role;
