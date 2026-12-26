-- Plazo por sección del examen de nivel (épica examen de nivel, historia 7; AD-38, AD-39, AD-50).
--
-- Las secciones se presentan en orden (lectura, escucha, escritura, habla; las de cantidad 0 no existen), de a una
-- y sin volver atrás. El intento guarda la sección actual, cuándo empezó y si la persona ya la terminó. `empezar`
-- abre la primera; después, `exam_section` cierra la actual y empieza la siguiente en dos pasos: el reloj de una
-- sección arranca solo cuando la persona la empieza, y sigue corriendo aunque salga del examen.
--
-- Un solo cálculo del plazo (`exam_section_deadline`): inicio + los minutos copiados al intento, sin pasar de la
-- medianoche de Bogotá. Los guardados que venían en camino se aceptan 30 s después del plazo, y pedir la subida de la
-- voz 120 s; a medianoche no hay gracia, porque el intento vence. Fuera de eso, `invalid` con
-- `detalle: 'seccion_cerrada'`. Si la última sección pasó su plazo y su gracia, la próxima operación de la persona
-- vence el intento y se califica con lo respondido.
--
-- `estado` trae la sección actual con los segundos que quedan según el servidor, y solo las preguntas de esa
-- sección mientras está abierta. Enviar con secciones por abrir se niega (`faltan_secciones`): una app vieja, que no
-- conoce las secciones, no gasta el intento del día.
--
-- Despliegue: esta migración va antes que la función `examen` nueva (`seccion`).

alter table public.exam_attempts
  -- Sección actual, cuándo empezó y cuándo la terminó la persona (nula si no la ha terminado). Nulas en los
  -- intentos cerrados antes de esta migración.
  add column section text check (section in ('read', 'listen', 'write', 'speak')),
  add column section_started_at timestamptz,
  add column section_closed_at timestamptz;

-- Cálculo del plazo --------------------------------------------------------------------------------------------

-- Las secciones de un intento, en orden, según los ajustes que copió.
create function public.exam_sections(p_settings jsonb) returns text[]
  language sql
  immutable
  set search_path = ''
as $$
  select coalesce(array_agg(s order by n), '{}')
  from unnest(array['read', 'listen', 'write', 'speak']) with ordinality as k(s, n)
  where (p_settings -> s ->> 'count')::integer > 0
$$;

-- La última sección de un intento.
create function public.exam_last_section(p_settings jsonb) returns text
  language sql
  immutable
  set search_path = ''
as $$
  select s.list[cardinality(s.list)] from (select public.exam_sections(p_settings) as list) s
$$;

-- Hasta cuándo dura la sección actual, sin la gracia. Sin sección (intentos viejos), la medianoche: `least` ignora
-- los nulos.
create function public.exam_section_deadline(p_row public.exam_attempts) returns timestamptz
  language sql
  stable
  set search_path = ''
as $$
  select least(
    p_row.section_started_at + make_interval(mins => (p_row.settings -> p_row.section ->> 'minutes')::integer),
    public.exam_reopens_at(p_row.day))
$$;

-- Segundos enteros que le quedan a la sección actual; 0 si ya se terminó o se cumplió el plazo.
create function public.exam_section_left(p_row public.exam_attempts) returns integer
  language sql
  stable
  set search_path = ''
as $$
  select case when p_row.section is null or p_row.section_closed_at is not null then 0
    else greatest(0, floor(extract(epoch from public.exam_section_deadline(p_row) - now())))::integer end
$$;

-- ¿Acepta el intento un guardado de `p_skill`? Solo en la sección actual, sin terminar y dentro del plazo más la
-- gracia.
create function public.exam_section_accepts(p_attempt uuid, p_skill text, p_grace interval) returns boolean
  language sql
  stable
  security definer
  set search_path = ''
as $$
  select exists (
    select 1 from public.exam_attempts a
    where a.id = p_attempt and a.section = p_skill and a.section_closed_at is null
      and now() < public.exam_section_deadline(a) + p_grace
  )
$$;

-- La sección actual como la ve la app: { skill, open, remaining_s, next: { skill, seconds } | null }. `seconds` es
-- lo que duraría la siguiente si empezara ahora. Nula sin sección.
create function public.exam_section_json(p_row public.exam_attempts) returns jsonb
  language sql
  stable
  set search_path = ''
as $$
  select case when p_row.section is not null then jsonb_build_object(
    'skill', p_row.section,
    'open', public.exam_section_left(p_row) > 0,
    'remaining_s', public.exam_section_left(p_row),
    'next', (
      select jsonb_build_object('skill', n.skill, 'seconds', greatest(0, least(
        (p_row.settings -> n.skill ->> 'minutes')::integer * 60,
        floor(extract(epoch from public.exam_reopens_at(p_row.day) - now()))))::integer)
      from (
        select s.list[array_position(s.list, p_row.section) + 1] as skill
        from (select public.exam_sections(p_row.settings) as list) s
      ) n
      where n.skill is not null
    )) end
$$;

-- Los intentos abiertos al migrar quedan en su primera sección, con el reloj desde ahora y sus respuestas.
update public.exam_attempts
set section = (public.exam_sections(settings))[1], section_started_at = now()
where status = 'abierto';

-- `seccion` ------------------------------------------------------------------------------------------------------

-- Un paso de sección en un intento abierto: `cerrar` termina la actual y `empezar` abre la siguiente, solo si la
-- actual ya se terminó o cumplió su plazo. Repetir un paso no cambia nada ni reinicia el reloj. `cerrar` una sección
-- anterior (otra pestaña ya avanzó) es `seccion_cerrada`; cualquier otra habilidad, `invalid`. Devuelve { ok } o
-- { error, detalle? }.
create function public.exam_section(p_user uuid, p_attempt uuid, p_skill text, p_step text) returns jsonb
  language plpgsql
  security definer
  set search_path = ''
as $$
declare
  v_row public.exam_attempts;
  v_list text[];
  v_now integer;
  v_asked integer;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_user::text, 0));
  perform public.exam_expire(p_user);
  select * into v_row from public.exam_attempts a
  where a.id = p_attempt and a.user_id = p_user and a.status = 'abierto';
  if v_row.id is null then
    return jsonb_build_object('error', 'invalid', 'detalle', 'cerrado');
  end if;
  v_list := public.exam_sections(v_row.settings);
  v_now := array_position(v_list, v_row.section);
  v_asked := array_position(v_list, p_skill);
  if v_now is null or v_asked is null or p_step is null or p_step not in ('cerrar', 'empezar') then
    return jsonb_build_object('error', 'invalid');
  end if;
  if v_asked < v_now then
    return jsonb_build_object('error', 'invalid', 'detalle', 'seccion_cerrada');
  end if;

  if p_step = 'cerrar' then
    if v_asked <> v_now then
      return jsonb_build_object('error', 'invalid');
    end if;
    update public.exam_attempts set section_closed_at = now()
    where id = p_attempt and section_closed_at is null;
  elsif v_asked = v_now + 1 then
    if public.exam_section_left(v_row) > 0 then
      return jsonb_build_object('error', 'invalid', 'detalle', 'seccion_abierta');
    end if;
    update public.exam_attempts
    set section = p_skill, section_started_at = now(), section_closed_at = null
    where id = p_attempt;
  elsif v_asked <> v_now then
    return jsonb_build_object('error', 'invalid');
  end if;
  return jsonb_build_object('ok', true);
end;
$$;

-- Funciones recreadas -----------------------------------------------------------------------------------------

-- La de 20261214; vence también el intento cuya última sección pasó su plazo y su gracia (120 s si es habla, por la
-- voz que venía subiendo; 30 s si no). Se llama con el candado de la persona tomado.
create or replace function public.exam_expire(p_user uuid) returns void
  language sql
  security definer
  set search_path = ''
as $$
  update public.exam_attempts a
  set status = 'vencido'
  where a.user_id = p_user and a.status = 'abierto'
    and (a.day < public.exam_today()
      or (a.section = public.exam_last_section(a.settings)
        and now() >= public.exam_section_deadline(a)
          + case when a.section = 'speak' then interval '120 seconds' else interval '30 seconds' end))
$$;

-- La de 20261216; el intento empieza con su primera sección abierta.
create or replace function public.exam_start(p_user uuid, p_mode text default 'examen', p_grader jsonb default null)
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

  insert into public.exam_attempts (user_id, mode, level, settings, day, data_epoch, ai_hold_id, grader,
    section, section_started_at)
  values (p_user, p_mode, v_level, v_settings, public.exam_today(),
    coalesce((select d.epoch from public.data_epoch d), 1), v_hold, case when v_ai then p_grader end,
    (public.exam_sections(v_settings))[1], now())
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

-- La de 20261214; solo en la sección actual y en plazo.
create or replace function public.exam_answer(p_user uuid, p_attempt uuid, p_slot integer, p_choice integer)
  returns jsonb
  language plpgsql
  security definer
  set search_path = ''
as $$
declare
  v_order jsonb;
  v_skill text;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_user::text, 0));
  perform public.exam_expire(p_user);
  if not exists (
    select 1 from public.exam_attempts a
    where a.id = p_attempt and a.user_id = p_user and a.status = 'abierto'
  ) then
    return jsonb_build_object('error', 'invalid', 'detalle', 'cerrado');
  end if;
  select an.option_order, an.skill into v_order, v_skill from public.exam_answers an
  where an.attempt_id = p_attempt and an.slot = p_slot;
  if v_order is null or p_choice is null or p_choice < 0 or p_choice >= jsonb_array_length(v_order) then
    return jsonb_build_object('error', 'invalid');
  end if;
  if not public.exam_section_accepts(p_attempt, v_skill, interval '30 seconds') then
    return jsonb_build_object('error', 'invalid', 'detalle', 'seccion_cerrada');
  end if;
  update public.exam_answers
  set answer = v_order ->> p_choice, answered_at = now()
  where attempt_id = p_attempt and slot = p_slot;
  return jsonb_build_object('ok', true);
end;
$$;

-- La de 20261216; solo en la sección actual y en plazo.
create or replace function public.exam_answer_text(p_user uuid, p_attempt uuid, p_slot integer, p_text text)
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
  if not public.exam_section_accepts(p_attempt, 'write', interval '30 seconds') then
    return jsonb_build_object('error', 'invalid', 'detalle', 'seccion_cerrada');
  end if;
  update public.exam_answers
  set answer = case when coalesce(p_text, '') ~ '^\s*$' then null else p_text end, answered_at = now()
  where attempt_id = p_attempt and slot = p_slot;
  return jsonb_build_object('ok', true);
end;
$$;

-- La de 20261217; solo en la sección actual y en plazo.
create or replace function public.exam_listen(p_user uuid, p_attempt uuid, p_slot integer, p_retry boolean default false)
  returns jsonb
  language plpgsql
  security definer
  set search_path = ''
as $$
declare
  v_answer public.exam_answers;
  v_path text;
  v_plays integer;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_user::text, 0));
  perform public.exam_expire(p_user);
  if not exists (
    select 1 from public.exam_attempts a
    where a.id = p_attempt and a.user_id = p_user and a.status = 'abierto'
  ) then
    return jsonb_build_object('error', 'invalid', 'detalle', 'cerrado');
  end if;
  select * into v_answer from public.exam_answers an
  where an.attempt_id = p_attempt and an.slot = p_slot and an.skill = 'listen';
  if v_answer.attempt_id is null then
    return jsonb_build_object('error', 'invalid');
  end if;
  if not public.exam_section_accepts(p_attempt, 'listen', interval '30 seconds') then
    return jsonb_build_object('error', 'invalid', 'detalle', 'seccion_cerrada');
  end if;
  select i.audio_path into v_path from public.exam_items i where i.id = v_answer.item_id;
  if v_path is null then
    return jsonb_build_object('error', 'invalid');
  end if;
  if coalesce(p_retry, false) and v_answer.last_play_at > now() - interval '30 seconds' then
    return jsonb_build_object('path', v_path, 'plays', v_answer.plays);
  end if;
  if v_answer.plays >= 2 then
    return jsonb_build_object('error', 'invalid', 'detalle', 'listen_used');
  end if;
  update public.exam_answers
  set plays = plays + 1, last_play_at = now()
  where attempt_id = p_attempt and slot = p_slot
  returning plays into v_plays;
  return jsonb_build_object('path', v_path, 'plays', v_plays);
end;
$$;

-- La de 20261226; solo en la sección actual y en plazo, con 120 s de gracia para subir la voz.
create or replace function public.exam_voice_take(p_user uuid, p_attempt uuid, p_slot integer, p_rerecord boolean default false)
  returns jsonb
  language plpgsql
  security definer
  set search_path = ''
as $$
declare
  v_takes integer;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_user::text, 0));
  perform public.exam_expire(p_user);
  if not exists (
    select 1 from public.exam_attempts a
    where a.id = p_attempt and a.user_id = p_user and a.status = 'abierto'
  ) then
    return jsonb_build_object('error', 'invalid', 'detalle', 'cerrado');
  end if;
  if not exists (
    select 1 from public.exam_answers an
    where an.attempt_id = p_attempt and an.slot = p_slot and an.skill = 'speak'
  ) then
    return jsonb_build_object('error', 'invalid');
  end if;
  if not public.exam_section_accepts(p_attempt, 'speak', interval '120 seconds') then
    return jsonb_build_object('error', 'invalid', 'detalle', 'seccion_cerrada');
  end if;
  v_takes := public.exam_voice_takes(p_user, p_attempt, p_slot);
  if v_takes > 0 and not coalesce(p_rerecord, false) then
    return jsonb_build_object('subida', true, 'takes', v_takes);
  end if;
  if v_takes >= 2 then
    return jsonb_build_object('error', 'invalid', 'detalle', 'takes_used');
  end if;
  return jsonb_build_object('path', public.exam_voice_path(p_user, p_attempt, p_slot, v_takes + 1), 'takes', v_takes);
end;
$$;

-- La de 20261214; con secciones por abrir se niega (`faltan_secciones`) y no gasta el día.
create or replace function public.exam_submit(p_user uuid, p_attempt uuid) returns jsonb
  language plpgsql
  security definer
  set search_path = ''
as $$
declare
  v_status text;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_user::text, 0));
  perform public.exam_expire(p_user);
  if exists (
    select 1 from public.exam_attempts a
    where a.id = p_attempt and a.user_id = p_user and a.status = 'abierto'
      and a.section is distinct from public.exam_last_section(a.settings)
  ) then
    return jsonb_build_object('error', 'invalid', 'detalle', 'faltan_secciones');
  end if;
  update public.exam_attempts
  set status = 'enviado', submitted_at = now()
  where id = p_attempt and user_id = p_user and status = 'abierto';
  select a.status into v_status from public.exam_attempts a
  where a.id = p_attempt and a.user_id = p_user;
  if v_status is null then
    return jsonb_build_object('error', 'invalid');
  end if;
  return jsonb_build_object('status', v_status);
end;
$$;

-- La de 20261226; solo las preguntas de la sección actual.
create or replace function public.exam_questions(p_attempt uuid) returns jsonb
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
    ) || case when a.skill = 'listen' then jsonb_build_object('plays', a.plays) else '{}'::jsonb end
    || case when a.skill = 'speak' then jsonb_build_object('takes', public.exam_voice_takes(t.user_id, a.attempt_id, a.slot))
      else '{}'::jsonb end
    order by a.slot), '[]'::jsonb)
  from public.exam_answers a
  join public.exam_items i on i.id = a.item_id
  join public.exam_attempts t on t.id = a.attempt_id
  where a.attempt_id = p_attempt and a.skill = t.section
$$;

-- La de 20261226 con la sección actual del intento abierto; las preguntas, solo mientras la sección está abierta.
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
  -- El último calificado hoy en Bogotá, aunque haya empezado ayer (enviado o vencido tras la medianoche).
  select * into v_last from public.exam_attempts a
  where a.user_id = p_user and a.mode = p_mode and a.status = 'calificado'
    and (a.day = public.exam_today()
      or (a.graded_at at time zone 'America/Bogota')::date = public.exam_today())
  order by a.graded_at desc
  limit 1;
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

-- Permisos ------------------------------------------------------------------------------------------------------

-- Lo nuevo, solo para service_role. Lo recreado conserva sus permisos: `create or replace` con la misma firma.
revoke all on function public.exam_sections(jsonb) from public, anon, authenticated;
revoke all on function public.exam_last_section(jsonb) from public, anon, authenticated;
revoke all on function public.exam_section_deadline(public.exam_attempts) from public, anon, authenticated;
revoke all on function public.exam_section_left(public.exam_attempts) from public, anon, authenticated;
revoke all on function public.exam_section_accepts(uuid, text, interval) from public, anon, authenticated;
revoke all on function public.exam_section_json(public.exam_attempts) from public, anon, authenticated;
revoke all on function public.exam_section(uuid, uuid, text, text) from public, anon, authenticated;

grant execute on function public.exam_sections(jsonb) to service_role;
grant execute on function public.exam_last_section(jsonb) to service_role;
grant execute on function public.exam_section_deadline(public.exam_attempts) to service_role;
grant execute on function public.exam_section_left(public.exam_attempts) to service_role;
grant execute on function public.exam_section_accepts(uuid, text, interval) to service_role;
grant execute on function public.exam_section_json(public.exam_attempts) to service_role;
grant execute on function public.exam_section(uuid, uuid, text, text) to service_role;
