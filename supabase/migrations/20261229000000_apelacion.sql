-- Apelación de la nota (épica examen de nivel, historia 10; AD-38, AD-40, AD-48, AD-49).
--
-- Quien reprueba el examen puede pedir, el mismo día y una vez por intento, que una persona revise su escritura, su
-- habla o las dos. Jhon marca la lista de chequeo en español de cada tarea con `supabase/guiones/apelaciones.sql`
-- (`exam_appeal_resolve`): aquí se guardan las marcas y su razón, nunca una nota. En el siguiente `estado`, la función
-- `examen` convierte las marcas en nota (la fórmula de la calibración), deja en cada tarea la más alta entre esa y la de
-- la IA, recalcula con la regla de `_shared` y guarda todo con `exam_appeal_apply`, en una sola transacción.
--
-- `exam_answers.score` no se toca: es el rastro de la nota de la IA y la base de la calibración.
--
-- Despliegue: esta migración va antes que la función `examen` y la app.

-- Revisión vigente de la nota: 1 al calificar y una más con la apelación aplicada (AD-40).
alter table public.exam_attempts
  add column revision integer not null default 1 check (revision between 1 and 999999);

-- Una por intento. Se borra con él (y él, con la cuenta).
create table public.exam_appeals (
  attempt_id uuid primary key references public.exam_attempts (id) on delete cascade,
  skills text[] not null
    check (cardinality(skills) between 1 and 2 and skills <@ array['write', 'speak'] and array_position(skills, null) is null),
  -- Por qué la persona no está de acuerdo.
  reason text not null check (char_length(reason) between 10 and 500),
  status text not null default 'en_revision' check (status in ('en_revision', 'resuelta', 'aplicada')),
  created_at timestamptz not null default now(),
  -- Lo de Jhon: { "17": "s t n s s" } y su razón, que la persona lee.
  marks jsonb check (jsonb_typeof(marks) = 'object'),
  answer text check (char_length(answer) between 1 and 500),
  resolved_at timestamptz,
  -- Rastro al aplicar: notas y aprobado anteriores del intento, y la nota de cada tarea marcada: { "17": 43 }.
  previous_scores jsonb,
  previous_passed boolean,
  ai_slot_scores jsonb,
  final_slot_scores jsonb,
  applied_at timestamptz,
  check (status = 'en_revision' or (marks is not null and answer is not null and resolved_at is not null)),
  check (status <> 'aplicada' or (previous_scores is not null and previous_passed is not null
    and ai_slot_scores is not null and final_slot_scores is not null and applied_at is not null))
);

create index exam_appeals_waiting_idx on public.exam_appeals (status) where status = 'en_revision';

alter table public.exam_appeals enable row level security;
revoke all on table public.exam_appeals from public, anon, authenticated;

-- Ayudas --------------------------------------------------------------------------------------------------------

-- El «resultado de hoy» de un modo: el último calificado hoy en Bogotá, aunque haya empezado ayer (enviado o vencido
-- tras la medianoche). Lo muestra `exam_status` y es el único que se puede apelar.
create function public.exam_today_result(p_user uuid, p_mode text) returns uuid
  language sql
  stable
  security definer
  set search_path = ''
as $$
  select a.id from public.exam_attempts a
  where a.user_id = p_user and a.mode = p_mode and a.status = 'calificado'
    and (a.day = public.exam_today()
      or (a.graded_at at time zone 'America/Bogota')::date = public.exam_today())
  order by a.graded_at desc
  limit 1
$$;

-- ¿Cuenta el intento para el progreso actual? De la época vigente y empezado después del último reinicio.
create function public.exam_attempt_current(p_row public.exam_attempts) returns boolean
  language sql
  stable
  security definer
  set search_path = ''
as $$
  select p_row.data_epoch = coalesce((select d.epoch from public.data_epoch d), 1)
    and p_row.started_at > coalesce(
      (select p.progress_reset_at from public.profiles p where p.id = p_row.user_id), '-infinity')
$$;

-- ¿Tiene la persona un examen en curso? Frena aplicar una apelación. No cuentan un simulacro ni un examen que espera
-- a la IA (`pendiente_ia`).
create function public.exam_in_progress(p_user uuid) returns boolean
  language sql
  stable
  security definer
  set search_path = ''
as $$
  select exists (
    select 1 from public.exam_attempts a
    where a.user_id = p_user and a.mode = 'examen'
      and a.status in ('abierto', 'enviado', 'vencido', 'calificando')
  )
$$;

-- ¿Hay algo que revisar en la respuesta? Una tarea vacía o sin audio vale 0 y no se marca.
create function public.exam_answer_reviewable(p_row public.exam_answers) returns boolean
  language sql
  immutable
  set search_path = ''
as $$
  select p_row.skill in ('write', 'speak') and p_row.score is not null
    and coalesce(case p_row.skill when 'write' then p_row.answer else p_row.transcript end, '') ~ '\S'
    and not coalesce(p_row.detail ?| array['empty', 'no_audio'], false)
$$;

-- Las apelaciones que ve la persona: hasta 5 de su progreso actual, primero las que esperan. La del resultado de hoy y la
-- última aplicada entran siempre, aunque haya muchas esperando. Una `resuelta` sin aplicar
-- sigue en revisión. Sin marcas, sin su texto y sin las notas por tarea.
create function public.exam_appeals_json(p_user uuid) returns jsonb
  language sql
  stable
  security definer
  set search_path = ''
as $$
  select coalesce(jsonb_agg(t.j order by t.n), '[]'::jsonb)
  from (
    select row_number() over (order by (p.status = 'aplicada'), coalesce(p.applied_at, p.created_at) desc, p.attempt_id) as n,
      a.id = public.exam_today_result(p_user, 'examen') as today,
      p.status = 'aplicada' and row_number() over (
        partition by p.status = 'aplicada' order by p.applied_at desc, p.attempt_id) = 1 as last_applied,
      jsonb_build_object(
        'attempt_id', p.attempt_id,
        'level', a.level,
        'skills', to_jsonb(p.skills),
        'status', case when p.status = 'aplicada' then 'aplicada' else 'en_revision' end,
        'revision', a.revision
      ) || case when p.status = 'aplicada' then jsonb_build_object(
        'answer', p.answer,
        'previous_scores', p.previous_scores,
        'scores', a.scores,
        'passed', a.passed
      ) else '{}'::jsonb end as j
    from public.exam_appeals p
    join public.exam_attempts a on a.id = p.attempt_id
    where a.user_id = p_user and public.exam_attempt_current(a)
    order by today desc, last_applied desc, n
    limit 5
  ) t
$$;

-- Las resueltas que ya se pueden aplicar, con lo que la función necesita para recalcular. Vacía con un examen en curso.
-- Incluye las de antes de un reinicio: su nota se guarda, sin eventos.
create function public.exam_appeals_ready(p_user uuid) returns jsonb
  language sql
  stable
  security definer
  set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
      'attempt_id', a.id,
      'settings', a.settings,
      'marks', p.marks,
      'answers', (
        select jsonb_agg(jsonb_build_object('slot', an.slot, 'skill', an.skill, 'score', an.score) order by an.slot)
        from public.exam_answers an where an.attempt_id = a.id)
    ) order by p.resolved_at, a.id), '[]'::jsonb)
  from public.exam_appeals p
  join public.exam_attempts a on a.id = p.attempt_id
  where a.user_id = p_user and p.status = 'resuelta' and not public.exam_in_progress(p_user)
$$;

-- Apelar ----------------------------------------------------------------------------------------------------------

-- `apelar`: guarda la apelación de un intento propio. Si ya hay una, no cambia nada y devuelve la que existe. Devuelve
-- { ok, status, created } o { error: 'invalid', detalle?: 'no_apelable' }.
create function public.exam_appeal(p_user uuid, p_attempt uuid, p_skills text[], p_reason text) returns jsonb
  language plpgsql
  security definer
  set search_path = ''
as $$
declare
  v_no constant jsonb := '{"error": "invalid", "detalle": "no_apelable"}'::jsonb;
  v_reason text := regexp_replace(p_reason, '^\s+|\s+$', '', 'g');
  v_row public.exam_attempts;
  v_status text;
  v_skills text[];
begin
  perform pg_advisory_xact_lock(hashtextextended(p_user::text, 0));
  select * into v_row from public.exam_attempts a where a.id = p_attempt and a.user_id = p_user;
  if v_row.id is null then
    return v_no;
  end if;
  select p.status into v_status from public.exam_appeals p where p.attempt_id = p_attempt;
  if v_status is not null then
    return jsonb_build_object('ok', true, 'created', false,
      'status', case when v_status = 'aplicada' then 'aplicada' else 'en_revision' end);
  end if;
  if v_reason is null or char_length(v_reason) not between 10 and 500 then
    return jsonb_build_object('error', 'invalid');
  end if;
  if v_row.mode <> 'examen' or v_row.status <> 'calificado' or v_row.passed is distinct from false
    or v_row.id is distinct from public.exam_today_result(p_user, 'examen')
    or not public.exam_attempt_current(v_row) then
    return v_no;
  end if;
  -- Solo habilidades con IA y con al menos una tarea respondida.
  select array_agg(distinct s) into v_skills from unnest(p_skills) s;
  if v_skills is null or exists (
    select 1 from unnest(v_skills) s
    where s is null or not exists (
      select 1 from public.exam_answers an
      where an.attempt_id = p_attempt and an.skill = s and public.exam_answer_reviewable(an))
  ) then
    return v_no;
  end if;
  insert into public.exam_appeals (attempt_id, skills, reason) values (p_attempt, v_skills, v_reason);
  return jsonb_build_object('ok', true, 'created', true, 'status', 'en_revision');
end;
$$;

-- Resolver (solo desde el editor SQL, como postgres) ----------------------------------------------------------------

-- Guarda las marcas de Jhon, una línea por tarea respondida de las habilidades apeladas: '17 s t n s s' (tarea y las 5
-- respuestas de la lista de chequeo). Si algo no cuadra no guarda nada y dice qué tarea corregir. Mientras no se haya
-- aplicado, volver a correrla reemplaza las marcas y la razón.
create function public.exam_appeal_resolve(p_attempt uuid, p_marks text[], p_reason text) returns text
  language plpgsql
  security definer
  set search_path = ''
as $$
declare
  v_reason text := regexp_replace(coalesce(p_reason, ''), '^\s+|\s+$', '', 'g');
  v_user uuid;
  v_appeal public.exam_appeals;
  v_answer public.exam_answers;
  v_line text;
  v_clean text;
  v_slot integer;
  v_marks jsonb := '{}'::jsonb;
  v_missing text;
begin
  select a.user_id into v_user from public.exam_attempts a where a.id = p_attempt;
  if v_user is null then
    raise exception 'no hay un intento con ese id' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(v_user::text, 0));
  select * into v_appeal from public.exam_appeals p where p.attempt_id = p_attempt;
  if v_appeal.attempt_id is null then
    raise exception 'ese intento no tiene apelación' using errcode = '22023';
  end if;
  if v_appeal.status = 'aplicada' then
    raise exception 'esa apelación ya se aplicó: no se puede cambiar' using errcode = '22023';
  end if;
  if char_length(v_reason) not between 1 and 500 then
    raise exception 'escribe tu razón (hasta 500 caracteres): la persona la va a leer' using errcode = '22023';
  end if;
  foreach v_line in array coalesce(p_marks, '{}') loop
    v_clean := lower(btrim(regexp_replace(coalesce(v_line, ''), '\s+', ' ', 'g')));
    if v_clean !~ '^[0-9]{1,3} ' then
      raise exception 'la línea «%» no empieza con el número de la tarea', v_line using errcode = '22023';
    end if;
    v_slot := split_part(v_clean, ' ', 1)::integer;
    v_clean := substr(v_clean, strpos(v_clean, ' ') + 1);
    select * into v_answer from public.exam_answers an
    where an.attempt_id = p_attempt and an.slot = v_slot and an.skill = any (v_appeal.skills);
    if v_answer.slot is null then
      raise exception 'la tarea % no es de esta apelación', v_slot using errcode = '22023';
    end if;
    if not public.exam_answer_reviewable(v_answer) then
      raise exception 'la tarea % no tiene respuesta: quita su línea', v_slot using errcode = '22023';
    end if;
    if v_marks ? v_slot::text then
      raise exception 'la tarea % está repetida', v_slot using errcode = '22023';
    end if;
    -- Las mismas marcas que lee `checklistScore`.
    if v_clean !~ '^[sn] [tan] [sn] [sn] [smn]$' then
      raise exception 'las marcas de la tarea % no valen: «%»', v_slot, v_clean using errcode = '22023';
    end if;
    v_marks := v_marks || jsonb_build_object(v_slot::text, v_clean);
  end loop;
  select string_agg(an.slot::text, ', ' order by an.slot) into v_missing
  from public.exam_answers an
  where an.attempt_id = p_attempt and an.skill = any (v_appeal.skills)
    and public.exam_answer_reviewable(an) and not v_marks ? an.slot::text;
  if v_missing is not null then
    raise exception 'faltan las marcas de la tarea %', v_missing using errcode = '22023';
  end if;
  update public.exam_appeals
  set status = 'resuelta', marks = v_marks, answer = v_reason, resolved_at = now()
  where attempt_id = p_attempt;
  return 'guardada: se aplica cuando la persona abra la app';
end;
$$;

-- Aplicar -----------------------------------------------------------------------------------------------------------

-- Guarda la nota recalculada por la función `examen` y, en la misma transacción, la revisión, los eventos y el estado.
-- `p_slot_scores`: { "17": { "marks": "s t n s s", "score": 85 } }, la nota final de cada tarea marcada con las marcas de
-- que salió: si Jhon las cambió mientras tanto no se aplica nada (`stale`). Ya aplicada, { ok } sin cambios. Devuelve
-- { ok, applied, events? } o { error: 'not_resolved' | 'busy' | 'stale' }.
create function public.exam_appeal_apply(p_attempt uuid, p_slot_scores jsonb, p_scores jsonb, p_passed boolean)
  returns jsonb
  language plpgsql
  security definer
  set search_path = ''
as $$
declare
  v_user uuid;
  v_appeal public.exam_appeals;
  v_before public.exam_attempts;
  v_revision integer;
  v_ai jsonb;
  v_final jsonb;
  v_events boolean := false;
begin
  select a.user_id into v_user from public.exam_attempts a where a.id = p_attempt;
  if v_user is null then
    return jsonb_build_object('error', 'not_resolved');
  end if;
  perform pg_advisory_xact_lock(hashtextextended(v_user::text, 0));
  select * into v_appeal from public.exam_appeals p where p.attempt_id = p_attempt;
  if v_appeal.status = 'aplicada' then
    return jsonb_build_object('ok', true, 'applied', false);
  end if;
  if v_appeal.status is distinct from 'resuelta' then
    return jsonb_build_object('error', 'not_resolved');
  end if;
  if public.exam_in_progress(v_user) then
    return jsonb_build_object('error', 'busy');
  end if;
  if p_passed is null or jsonb_typeof(p_scores) is distinct from 'object'
    or jsonb_typeof(p_scores -> 'total') is distinct from 'number'
    or jsonb_typeof(p_slot_scores) is distinct from 'object' then
    raise exception 'nota inválida' using errcode = '22023';
  end if;
  if (select coalesce(jsonb_object_agg(s.key, s.value -> 'marks'), '{}'::jsonb) from jsonb_each(p_slot_scores) s)
    is distinct from v_appeal.marks then
    return jsonb_build_object('error', 'stale');
  end if;
  select jsonb_object_agg(an.slot::text, an.score),
    jsonb_object_agg(an.slot::text, (p_slot_scores -> an.slot::text ->> 'score')::integer)
  into v_ai, v_final
  from public.exam_answers an
  where an.attempt_id = p_attempt and v_appeal.marks ? an.slot::text;
  -- La nota nunca baja.
  if exists (
    select 1 from jsonb_each_text(v_final) f
    where f.value is null or f.value::integer > 100 or f.value::integer < (v_ai ->> f.key)::integer
  ) then
    raise exception 'nota inválida' using errcode = '22023';
  end if;

  select * into v_before from public.exam_attempts a where a.id = p_attempt;
  update public.exam_attempts
  set scores = p_scores, passed = p_passed, revision = revision + 1
  where id = p_attempt
  returning revision into v_revision;
  update public.exam_appeals
  set status = 'aplicada', applied_at = now(), previous_scores = v_before.scores, previous_passed = v_before.passed,
    ai_slot_scores = v_ai, final_slot_scores = v_final
  where attempt_id = p_attempt;

  -- Empezado antes del último reinicio o en otra época: la nota se guarda sin eventos (AD-40).
  if public.exam_attempt_current(v_before) then
    begin
      perform public.insert_server_event(
        v_user,
        'server.exam_attempt@1',
        jsonb_build_object(
          'attempt_id', p_attempt, 'level', v_before.level, 'modo', v_before.mode, 'revision', v_revision,
          'scores', p_scores, 'passed', p_passed),
        now(),
        public.exam_attempt_event_id(p_attempt, v_revision)
      );
      if p_passed then
        -- Id fijo por cuenta y nivel: si ya lo aprobó con otro intento, no se duplica.
        perform public.insert_server_event(
          v_user,
          'server.level_passed@1',
          jsonb_build_object('level', v_before.level, 'attempt_id', p_attempt),
          now(),
          public.exam_level_passed_id(v_user, v_before.level)
        );
      end if;
      v_events := true;
    exception when sqlstate 'PT409' then
      v_events := false;
    end;
  end if;
  return jsonb_build_object('ok', true, 'applied', true, 'events', v_events);
end;
$$;

-- Aviso -------------------------------------------------------------------------------------------------------------

-- Cuántas esperan a Jhon. La lee el flujo «Aviso de apelaciones» como postgres: solo la cantidad.
create function public.exam_appeals_waiting() returns integer
  language sql
  stable
  security definer
  set search_path = ''
as $$
  select count(*)::integer from public.exam_appeals p where p.status = 'en_revision'
$$;

-- Funciones recreadas -----------------------------------------------------------------------------------------

-- La de 20261228 con `appeals` (lo que ve la persona) y `appeals_ready` (lo que la función debe aplicar; nunca sale).
create or replace function public.exam_status(p_user uuid, p_mode text default 'examen', p_grader jsonb default null)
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
  where a.user_id = p_user and a.mode = p_mode and a.status not in ('calificado', 'anulado')
  limit 1;
  -- El último calificado hoy en Bogotá: el mismo que se puede apelar.
  select * into v_last from public.exam_attempts a where a.id = public.exam_today_result(p_user, p_mode);
  -- Retoma: las secciones del intento en curso, con los ajustes copiados al empezar.
  if v_open.id is not null then
    v_settings := v_open.settings;
  end if;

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
      'questions', case when v_open.status = 'abierto' and public.exam_section_left(v_open) > 0
        then public.exam_questions(v_open.id) else '[]'::jsonb end,
      'section', case when v_open.status = 'abierto' then public.exam_section_json(v_open) end
    ) end,
    'result', case when v_last.id is null then null else jsonb_build_object(
      'attempt_id', v_last.id,
      'level', v_last.level,
      'passed', v_last.passed,
      'scores', v_last.scores
    ) end,
    -- El último intento, si se anuló (audio vencido sin transcribir): hasta que empiece otro.
    'annulled', (
      select jsonb_build_object('attempt_id', t.id, 'level', t.level)
      from (
        select a.id, a.level, a.status from public.exam_attempts a
        where a.user_id = p_user and a.mode = p_mode
        order by a.started_at desc, a.id
        limit 1
      ) t
      where t.status = 'anulado'
    ),
    'sections', (
      select coalesce(jsonb_agg(jsonb_build_object(
          'skill', s, 'count', (v_settings -> s ->> 'count')::integer,
          'minutes', (v_settings -> s ->> 'minutes')::integer) order by n), '[]'::jsonb)
      from unnest(array['read', 'listen', 'write', 'speak']) with ordinality as k(s, n)
      where (v_settings -> s ->> 'count')::integer > 0
    ),
    -- Simulacros: usados hoy (de cualquier nivel), los que caben por día y si ya aprobó uno de TU NIVEL.
    'mocks', jsonb_build_object(
      'used', public.exam_mocks_used(p_user),
      'limit', (select s.mocks_per_day from public.exam_settings s),
      'passed', public.exam_mock_passed(p_user, v_elig ->> 'level')
    ),
    -- De los dos modos: primero los del que se pide, que la función califica con el tiempo que tiene.
    'pending', (
      select coalesce(jsonb_agg(a.id order by (a.mode = p_mode) desc, a.started_at, a.id), '[]'::jsonb) from public.exam_attempts a
      where a.user_id = p_user
        and (a.status in ('enviado', 'vencido')
          or (a.status = 'calificando' and a.lease_until < now())
          or (a.status = 'pendiente_ia' and a.retry_at <= now()))
    ),
    'appeals', public.exam_appeals_json(p_user),
    'appeals_ready', public.exam_appeals_ready(p_user)
  );
end;
$$;

-- Permisos ------------------------------------------------------------------------------------------------------

-- Solo para service_role. `exam_status` conserva los suyos.
revoke all on function public.exam_today_result(uuid, text) from public, anon, authenticated;
revoke all on function public.exam_attempt_current(public.exam_attempts) from public, anon, authenticated;
revoke all on function public.exam_in_progress(uuid) from public, anon, authenticated;
revoke all on function public.exam_answer_reviewable(public.exam_answers) from public, anon, authenticated;
revoke all on function public.exam_appeals_json(uuid) from public, anon, authenticated;
revoke all on function public.exam_appeals_ready(uuid) from public, anon, authenticated;
revoke all on function public.exam_appeal(uuid, uuid, text[], text) from public, anon, authenticated;
revoke all on function public.exam_appeal_apply(uuid, jsonb, jsonb, boolean) from public, anon, authenticated;

grant execute on function public.exam_today_result(uuid, text) to service_role;
grant execute on function public.exam_attempt_current(public.exam_attempts) to service_role;
grant execute on function public.exam_in_progress(uuid) to service_role;
grant execute on function public.exam_answer_reviewable(public.exam_answers) to service_role;
grant execute on function public.exam_appeals_json(uuid) to service_role;
grant execute on function public.exam_appeals_ready(uuid) to service_role;
grant execute on function public.exam_appeal(uuid, uuid, text[], text) to service_role;
grant execute on function public.exam_appeal_apply(uuid, jsonb, jsonb, boolean) to service_role;

-- Ni service_role: las corre postgres, desde el editor SQL y el flujo del aviso.
revoke all on function public.exam_appeal_resolve(uuid, text[], text) from public, anon, authenticated, service_role;
revoke all on function public.exam_appeals_waiting() from public, anon, authenticated, service_role;
