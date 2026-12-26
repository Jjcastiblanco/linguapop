-- Simulacro del examen de nivel (épica examen de nivel, historia 8; AD-38, AD-40, AD-41, AD-46, AD-50).
--
-- El simulacro es el mismo examen de cuatro secciones con sus propias preguntas (`kind = 'simulacro'`) y el mismo
-- motor de intentos. Hasta `exam_settings.mocks_per_day` por día de Bogotá, contando todo intento de hoy de cualquier
-- nivel menos los anulados. Aprobar uno escribe `server.mock_passed@1`, nunca `server.level_passed@1`, y abre el
-- examen de ese nivel: sin uno de la época vigente y posterior al último reinicio, el examen responde `not_eligible`
-- con `detalle: 'sin_simulacro'`. No gasta el día del examen. No empieza (`quota`) si dejaría la reserva de IA por
-- debajo de lo que aparta un examen.
--
-- Un intento de examen ya abierto al migrar se retoma y se califica igual: la regla solo se mira al empezar.
--
-- Despliegue: el banco del simulacro se carga antes; esta migración va antes que la función `examen` y la app.
-- Cambiar el límite: `update public.exam_settings set mocks_per_day = 3;`

alter table public.exam_settings
  add column mocks_per_day integer not null default 2 check (mocks_per_day between 0 and 50);

-- Ayudas --------------------------------------------------------------------------------------------------------

-- ¿Tiene la cuenta un simulacro aprobado de ese nivel (época vigente, después del reinicio)?
create function public.exam_mock_passed(p_user uuid, p_level text) returns boolean
  language sql
  stable
  security definer
  set search_path = ''
as $$
  select exists (
    select 1 from public.progress_events e
    where e.user_id = p_user
      and e.type = 'server.mock_passed@1'
      and e.status = 'accepted'
      and e.payload ->> 'level' = p_level
      and e.data_epoch = coalesce((select d.epoch from public.data_epoch d), 1)
      and e.occurred_at > coalesce(
        (select p.progress_reset_at from public.profiles p where p.id = p_user), '-infinity')
  )
$$;

-- Id de `server.mock_passed@1`: uno por intento.
create function public.exam_mock_passed_id(p_attempt uuid) returns uuid
  language sql
  immutable
  set search_path = ''
as $$
  select extensions.uuid_generate_v5(public.exam_event_namespace(), p_attempt::text || ':server.mock_passed@1')
$$;

-- Simulacros que la cuenta empezó hoy (Bogotá), de cualquier nivel; los anulados no cuentan.
create function public.exam_mocks_used(p_user uuid) returns integer
  language sql
  stable
  security definer
  set search_path = ''
as $$
  select count(*)::integer from public.exam_attempts a
  where a.user_id = p_user and a.mode = 'simulacro' and a.status <> 'anulado' and a.day = public.exam_today()
$$;

-- Funciones recreadas -----------------------------------------------------------------------------------------

-- La de 20261226 con el límite diario del simulacro y, para el examen, un simulacro aprobado del nivel.
create or replace function public.exam_eligibility(p_user uuid, p_mode text, p_grader jsonb default null) returns jsonb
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
    where a.user_id = p_user and a.mode = p_mode and a.status not in ('calificado', 'anulado')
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
  elsif p_mode = 'simulacro' then
    if public.exam_mocks_used(p_user) >= (select s.mocks_per_day from public.exam_settings s) then
      return jsonb_build_object('level', v_level, 'blocked', 'attempt_used',
        'reopens_at', public.exam_reopens_at(public.exam_today()));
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
  -- De último: el día gastado, el banco y la calibración mandan antes.
  if p_mode = 'examen' and not public.exam_mock_passed(p_user, v_level) then
    return jsonb_build_object('level', v_level, 'blocked', 'not_eligible', 'detalle', 'sin_simulacro');
  end if;
  return jsonb_build_object('level', v_level, 'blocked', null);
end;
$$;

-- La de 20261227; acepta los dos modos y el simulacro deja en la reserva lo que aparta un examen.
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
  v_spent bigint;
begin
  if p_mode is null or p_mode not in ('examen', 'simulacro') then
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
    -- Un simulacro no empieza si dejaría la reserva por debajo del costo de un examen. El candado es el de
    -- `ai_take` (reentrante): entre esta cuenta y el aparte nadie más aparta. Orden: siempre persona y luego este.
    if p_mode = 'simulacro' then
      perform pg_advisory_xact_lock(hashtextextended('ai_usage', 0));
      select coalesce(sum(case when u.settled_at is null then greatest(u.held, u.used) else u.used end), 0)
      into v_spent
      from public.ai_usage u
      where u.day_utc = (now() at time zone 'utc')::date and public.ai_is_exam(u.use);
      if v_spent + 2 * (select s.ai_hold_neurons from public.exam_settings s)
        > (select s.ai_reserve from public.exam_settings s) then
        return jsonb_build_object('error', 'quota');
      end if;
    end if;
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

-- La de 20261216; un simulacro aprobado escribe `server.mock_passed@1`.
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
      elsif p_passed and v_row.mode = 'simulacro' then
        perform public.insert_server_event(
          v_user,
          'server.mock_passed@1',
          jsonb_build_object('attempt_id', v_row.id, 'level', v_row.level),
          now(),
          public.exam_mock_passed_id(v_row.id)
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

-- La de 20261227 con `mocks`, y los pendientes en orden: primero los del modo que se pide.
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
    )
  );
end;
$$;

-- Validador -------------------------------------------------------------------------------------------------------

-- El de 20261214 con `server.mock_passed@1` ({ attempt_id, level }).
create or replace function public.progress_events_validate_examen(p_event public.progress_events)
  returns public.progress_events
  language plpgsql
  set search_path = ''
as $$
declare
  v_p jsonb := p_event.payload;
  v_uuid constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  v_skill text;
begin
  if p_event.type = 'server.level_passed@1' then
    if jsonb_typeof(v_p) is distinct from 'object'
      or coalesce(v_p ->> 'level', '') not in ('A1', 'A2', 'B1', 'B2', 'C1', 'C2')
      or jsonb_typeof(v_p -> 'level') is distinct from 'string'
      or (v_p ? 'attempt_id' and (jsonb_typeof(v_p -> 'attempt_id') is distinct from 'string'
        or (v_p ->> 'attempt_id') !~ v_uuid)) then
      raise exception 'server.level_passed@1 con un payload inválido' using errcode = '23514';
    end if;
  elsif p_event.type = 'server.mock_passed@1' then
    if jsonb_typeof(v_p) is distinct from 'object'
      or jsonb_typeof(v_p -> 'attempt_id') is distinct from 'string' or (v_p ->> 'attempt_id') !~ v_uuid
      or jsonb_typeof(v_p -> 'level') is distinct from 'string'
      or coalesce(v_p ->> 'level', '') not in ('A1', 'A2', 'B1', 'B2', 'C1', 'C2') then
      raise exception 'server.mock_passed@1 con un payload inválido' using errcode = '23514';
    end if;
  elsif p_event.type = 'server.exam_attempt@1' then
    if jsonb_typeof(v_p) is distinct from 'object'
      or jsonb_typeof(v_p -> 'attempt_id') is distinct from 'string' or (v_p ->> 'attempt_id') !~ v_uuid
      or coalesce(v_p ->> 'level', '') not in ('A1', 'A2', 'B1', 'B2', 'C1', 'C2')
      or coalesce(v_p ->> 'modo', '') not in ('examen', 'simulacro')
      or jsonb_typeof(v_p -> 'revision') is distinct from 'number' or (v_p ->> 'revision') !~ '^[1-9][0-9]{0,5}$'
      or jsonb_typeof(v_p -> 'passed') is distinct from 'boolean'
      or jsonb_typeof(v_p -> 'scores') is distinct from 'object'
      or jsonb_typeof(v_p -> 'scores' -> 'total') is distinct from 'number'
      or (v_p -> 'scores' ->> 'total') !~ '^(100|[1-9]?[0-9])$' then
      raise exception 'server.exam_attempt@1 con un payload inválido' using errcode = '23514';
    end if;
    foreach v_skill in array array['read', 'write', 'listen', 'speak'] loop
      if not (v_p -> 'scores' ? v_skill)
        or (jsonb_typeof(v_p -> 'scores' -> v_skill) <> 'null'
          and (jsonb_typeof(v_p -> 'scores' -> v_skill) <> 'number'
            or (v_p -> 'scores' ->> v_skill) !~ '^(100|[1-9]?[0-9])$')) then
        raise exception 'server.exam_attempt@1 con un payload inválido' using errcode = '23514';
      end if;
    end loop;
  end if;
  return p_event;
end;
$$;

-- Permisos ------------------------------------------------------------------------------------------------------

-- Lo nuevo, solo para service_role. Lo recreado conserva sus permisos: `create or replace` con la misma firma.
revoke all on function public.exam_mock_passed(uuid, text) from public, anon, authenticated;
revoke all on function public.exam_mock_passed_id(uuid) from public, anon, authenticated;
revoke all on function public.exam_mocks_used(uuid) from public, anon, authenticated;

grant execute on function public.exam_mock_passed(uuid, text) to service_role;
grant execute on function public.exam_mock_passed_id(uuid) to service_role;
grant execute on function public.exam_mocks_used(uuid) to service_role;
