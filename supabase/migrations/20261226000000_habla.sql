-- Sección de habla del examen de nivel (épica examen de nivel, historia 6; AD-38, AD-42 a AD-47, AD-50).
--
-- El examen pide 2 tareas de habla. La app graba hasta 60 s y sube el audio al bucket privado `examen-voz` con una
-- URL firmada (operación `url_voz` de la función `examen`) a una ruta que fija el servidor:
-- `<persona>/<intento>/<slot>-<toma>`. Se puede regrabar una vez. Las tomas no se cuentan en una columna: una toma
-- existe si su archivo está en el bucket, así una subida fallida no gasta la regrabación.
--
-- Al calificar, `exam_claim` fija una sola vez la toma que vale (`voice_path`; sin ninguna, nota 0), la función la
-- transcribe con Whisper, guarda la transcripción antes de calificar (`exam_save_transcript`, para no pagar Whisper
-- dos veces), califica y borra todas las tomas del slot. `transcript` nula = sin transcribir; `''` = no se oyó
-- nada (nota 0). Ni la transcripción ni el detalle salen a la app.
--
-- Limpieza (AD-44): cada hora el trabajo `purge-exam-voice` llama con `pg_net` a la operación `limpiar` de la
-- función, que borra con la API de Storage lo que diga `exam_voice_expired`: audio de más de 47 h o de cuentas
-- borradas. Borrar filas de `storage.objects` por SQL no borra el archivo: nunca se hace aquí. La dirección de la
-- función se guarda una vez en cada base con `supabase/guiones/limpieza-de-voz.sql`; sin ella el trabajo solo avisa
-- en el registro. Si el audio que vence es el que faltaba transcribir, antes de devolverlo el intento queda
-- `anulado`: sin nota ni evento, no gasta el día y la persona puede empezar otro.
--
-- Subir `speak_count` a 2 cierra el examen (`not_eligible`: `sin_banco` o `not_calibrated`) en todo nivel sin
-- tareas de habla o sin su calibración, y hace que la carga exija 6 en cada (nivel, tipo) con preguntas.
--
-- Despliegue: esta migración va antes que la función `examen` nueva (`url_voz`, `limpiar`).

create extension if not exists pg_net with schema extensions;

-- Bucket -----------------------------------------------------------------------------------------------------

-- Privado, solo lo que graba `MediaRecorder` (webm/opus o mp4) hasta 1 MiB. Sin políticas: ninguna persona lee ni
-- escribe con su sesión; se sube solo con la URL firmada y el servidor lee y borra con su clave.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('examen-voz', 'examen-voz', false, 1048576, array['audio/webm', 'audio/mp4'])
on conflict (id) do update
  set public = false, file_size_limit = 1048576, allowed_mime_types = array['audio/webm', 'audio/mp4'];

-- Ajustes, respuestas e intentos -------------------------------------------------------------------------------

update public.exam_settings set speak_count = 2;

alter table public.exam_answers
  -- La toma que se califica, fijada al reclamar el intento por primera vez.
  add column voice_path text check (voice_path is null or voice_path ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}/[0-9]{1,3}-[12]$'),
  add column transcript text check (transcript is null or char_length(transcript) <= 2000);

alter table public.exam_attempts
  -- Día UTC (el de la reserva) en que el intento tomó otro aparte: a lo sumo uno por día.
  add column ai_extra_day date,
  drop constraint exam_attempts_status_check,
  add constraint exam_attempts_status_check
    check (status in ('abierto', 'enviado', 'vencido', 'calificando', 'calificado', 'pendiente_ia', 'anulado'));

-- Un solo intento no final por persona y modo; un anulado es final.
drop index public.exam_attempts_one_open;
create unique index exam_attempts_one_open on public.exam_attempts (user_id, mode)
  where status not in ('calificado', 'anulado');

-- Tomas --------------------------------------------------------------------------------------------------------

-- Ruta de una toma; nula sin toma (0).
create function public.exam_voice_path(p_user uuid, p_attempt uuid, p_slot integer, p_take integer) returns text
  language sql
  immutable
  set search_path = ''
as $$
  select case when p_take in (1, 2) then p_user || '/' || p_attempt || '/' || p_slot || '-' || p_take end
$$;

-- La última toma subida de un slot (0, 1 o 2), según lo que hay en el bucket.
create function public.exam_voice_takes(p_user uuid, p_attempt uuid, p_slot integer) returns integer
  language sql
  stable
  security definer
  set search_path = ''
as $$
  select coalesce(max(t.n), 0)
  from unnest(array[1, 2]) as t(n)
  join storage.objects o on o.bucket_id = 'examen-voz'
    and o.name = public.exam_voice_path(p_user, p_attempt, p_slot, t.n)
$$;

-- `url_voz`: la ruta donde la app puede subir la siguiente toma de un slot de habla de un intento abierto de hoy,
-- con las guardas de `exam_listen`. Sin ninguna subida, la toma 1. Con una subida: sin `p_rerecord` responde
-- { subida: true, takes } (la app perdió la respuesta de su subida); con él, la toma 2. Con las dos subidas,
-- regrabar es { error: 'invalid', detalle: 'takes_used' }. Devuelve { path, takes }.
create function public.exam_voice_take(p_user uuid, p_attempt uuid, p_slot integer, p_rerecord boolean default false)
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

-- Funciones recreadas -----------------------------------------------------------------------------------------

-- La de 20261216; un intento anulado no cuenta como intento en curso ni gasta el día.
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

-- La de 20261217 con `takes` (tomas subidas) en los slots de habla: ni ruta, ni transcripción.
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
  where a.attempt_id = p_attempt
$$;

-- La de 20261217; un anulado no es un intento en curso, y `annulled` lo informa hasta que empiece otro.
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
      'questions', case when v_open.status = 'abierto' then public.exam_questions(v_open.id) else '[]'::jsonb end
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

-- La de 20261216 con el habla: fija la toma que vale y devuelve su ruta (`voice`), la transcripción si ya la hay y
-- el enunciado. Solo para la función `examen`: nada de esto sale a la app.
create or replace function public.exam_claim(p_attempt uuid) returns jsonb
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

  -- Habla: la primera vez que se reclama fija la última toma subida; sin ninguna, vale 0 desde ahora. Una subida
  -- posterior (URL vieja) ya no cambia nada.
  update public.exam_answers an
  set voice_path = public.exam_voice_path(v_user, p_attempt, an.slot, t.n),
    score = case when t.n = 0 then 0 end,
    detail = case when t.n = 0 then '{"no_audio": true}'::jsonb end
  from (
    select s.slot, public.exam_voice_takes(v_user, p_attempt, s.slot) as n
    from public.exam_answers s where s.attempt_id = p_attempt and s.skill = 'speak'
  ) t
  where an.attempt_id = p_attempt and an.slot = t.slot and an.skill = 'speak'
    and an.voice_path is null and an.score is null;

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
          'voice', case when an.skill = 'speak' and an.score is null then an.voice_path end,
          'transcript', case when an.skill = 'speak' and an.score is null then an.transcript end,
          'question', case when an.skill in ('write', 'speak') and an.score is null then i.prompt -> 'question' end,
          'passage', case when an.skill in ('write', 'speak') and an.score is null then i.prompt -> 'passage' end))
        || jsonb_build_object('score', an.score)
        order by an.slot), '[]'::jsonb)
      from public.exam_answers an
      join public.exam_items i on i.id = an.item_id
      where an.attempt_id = p_attempt
    )
  );
end;
$$;

-- Transcripción y cupo ------------------------------------------------------------------------------------------

-- Guarda la transcripción de una respuesta de habla, una sola vez y con el arriendo vigente, y cobra Whisper al
-- aparte del intento. `''` vale: se transcribió y no se oyó nada. Devuelve { ok } o { error: 'lease' |
-- 'transcribed' }.
create function public.exam_save_transcript(
  p_attempt uuid, p_slot integer, p_transcript text, p_usage jsonb, p_lease uuid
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
  if p_transcript is null or char_length(p_transcript) > 2000 then
    raise exception 'transcripción inválida' using errcode = '22023';
  end if;
  select * into v_row from public.exam_attempts a
  where a.id = p_attempt and a.status = 'calificando' and a.lease_token = p_lease;
  if v_row.id is null then
    return jsonb_build_object('error', 'lease');
  end if;
  update public.exam_answers
  set transcript = p_transcript
  where attempt_id = p_attempt and slot = p_slot and skill = 'speak'
    and voice_path is not null and transcript is null and score is null;
  if not found then
    return jsonb_build_object('error', 'transcribed');
  end if;
  if v_row.ai_hold_id is not null and p_usage is not null then
    perform public.ai_charge(v_row.ai_hold_id, p_usage);
  end if;
  return jsonb_build_object('ok', true);
end;
$$;

-- ¿Queda cupo para otra llamada de IA en el intento que se está calificando? Con el aparte agotado (o ya borrado
-- por viejo) toma otro de la reserva del examen, a lo sumo uno por intento y día UTC, y cierra el anterior. Sin
-- reserva no hay cupo: el intento sigue `pendiente_ia`.
create or replace function public.exam_ai_room(p_attempt uuid) returns boolean
  language plpgsql
  volatile
  security definer
  set search_path = ''
as $$
declare
  v_today constant date := (now() at time zone 'utc')::date;
  v_user uuid;
  v_row public.exam_attempts;
  v_take jsonb;
begin
  select a.user_id into v_user from public.exam_attempts a where a.id = p_attempt;
  if v_user is null then
    return false;
  end if;
  perform pg_advisory_xact_lock(hashtextextended(v_user::text, 0));
  select * into v_row from public.exam_attempts a where a.id = p_attempt;
  if exists (select 1 from public.ai_usage u where u.id = v_row.ai_hold_id and u.used < u.held) then
    return true;
  end if;
  if v_row.status is distinct from 'calificando' or v_row.ai_extra_day = v_today then
    return false;
  end if;
  v_take := public.ai_take(v_user, 'examen', (select s.ai_hold_neurons from public.exam_settings s));
  if (v_take ->> 'ok')::boolean is not true then
    return false;
  end if;
  if v_row.ai_hold_id is not null then
    perform public.ai_settle(v_user, v_row.ai_hold_id, '{}'::jsonb);
  end if;
  update public.exam_attempts
  set ai_hold_id = (v_take ->> 'hold_id')::uuid, ai_extra_day = v_today
  where id = p_attempt;
  return true;
end;
$$;

-- Limpieza ----------------------------------------------------------------------------------------------------

-- `limpiar`: las rutas del bucket que hay que borrar ya: de más de 47 h (el máximo prometido es 48 h) o de una
-- cuenta que ya no existe; a lo sumo 500 por corrida. No borra nada: eso lo hace la función con la API de Storage.
--
-- Bajo el candado de cada persona, y antes de devolver sus rutas, anula el intento sin calificar si la toma que
-- vale de algún slot venció sin transcribir (o se perdió: fijada, sin archivo y con el intento de más de 47 h), y
-- cierra su aparte de IA. Un intento con el arriendo vigente se está calificando: sus rutas quedan para la próxima.
-- Dos corridas a la vez: la segunda no devuelve nada.
create function public.exam_voice_expired() returns jsonb
  language plpgsql
  security definer
  set search_path = ''
as $$
declare
  v_limit constant timestamptz := now() - interval '47 hours';
  v_names text[];
  v_user uuid;
  v_annulled record;
begin
  if not pg_try_advisory_xact_lock(hashtextextended('exam_voice_expired', 0)) then
    return jsonb_build_object('paths', '[]'::jsonb);
  end if;

  select coalesce(array_agg(c.name), '{}') into v_names
  from (
    select o.name from storage.objects o
    where o.bucket_id = 'examen-voz'
      and (o.created_at < v_limit
        or not exists (select 1 from auth.users u where u.id::text = split_part(o.name, '/', 1)))
    order by o.created_at
    limit 500
  ) c;

  -- En orden fijo, para que dos transacciones no se crucen con los candados.
  for v_user in
    select a.user_id from public.exam_attempts a
    where a.status not in ('calificado', 'anulado')
      and (a.user_id::text in (select split_part(n, '/', 1) from unnest(v_names) n)
        or (a.started_at < v_limit and exists (
          select 1 from public.exam_answers an
          where an.attempt_id = a.id and an.voice_path is not null and an.transcript is null and an.score is null)))
    group by a.user_id
    order by a.user_id
  loop
    perform pg_advisory_xact_lock(hashtextextended(v_user::text, 0));
    for v_annulled in
      update public.exam_attempts a
      set status = 'anulado', lease_token = null, lease_until = null, retry_at = null
      where a.user_id = v_user and a.status not in ('calificado', 'anulado')
        and not (a.status = 'calificando' and a.lease_until >= now())
        and exists (
          select 1 from public.exam_answers an
          where an.attempt_id = a.id and an.skill = 'speak' and an.transcript is null and an.score is null
            and (coalesce(an.voice_path, public.exam_voice_path(a.user_id, a.id, an.slot,
                public.exam_voice_takes(a.user_id, a.id, an.slot))) = any (v_names)
              or (an.voice_path is not null and a.started_at < v_limit and not exists (
                select 1 from storage.objects o where o.bucket_id = 'examen-voz' and o.name = an.voice_path)))
        )
      returning a.ai_hold_id
    loop
      if v_annulled.ai_hold_id is not null then
        perform public.ai_settle(v_user, v_annulled.ai_hold_id, '{}'::jsonb);
      end if;
    end loop;
  end loop;

  return jsonb_build_object('paths', (
    select coalesce(jsonb_agg(n), '[]'::jsonb) from unnest(v_names) n
    where not exists (
      select 1 from public.exam_attempts a
      where a.id::text = split_part(n, '/', 2) and a.status = 'calificando' and a.lease_until >= now())
  ));
end;
$$;

-- Dirección de la función `examen` de este entorno, para la limpieza. Una sola fila, solo servidor; se guarda una
-- vez con `supabase/guiones/limpieza-de-voz.sql`.
create table public.exam_voice_cleanup (
  singleton boolean primary key default true check (singleton),
  function_url text not null check (function_url ~ '^https?://[^[:space:]]+/functions/v1/examen$')
);
alter table public.exam_voice_cleanup enable row level security;
revoke all on table public.exam_voice_cleanup from public, anon, authenticated;

-- Pide la limpieza a la función. `pg_net` no espera la respuesta: queda unas horas en `net._http_response`.
create function public.purge_exam_voice() returns void
  language plpgsql
  security definer
  set search_path = ''
as $$
declare
  v_url text := (select c.function_url from public.exam_voice_cleanup c);
begin
  if v_url is null then
    raise warning 'purge-exam-voice: falta la dirección de la función examen (supabase/guiones/limpieza-de-voz.sql)';
    return;
  end if;
  perform net.http_post(
    url := v_url,
    body := '{"op": "limpiar"}'::jsonb,
    headers := '{"Content-Type": "application/json"}'::jsonb,
    timeout_milliseconds := 60000
  );
end;
$$;

-- Cada hora, al minuto 23.
select cron.schedule('purge-exam-voice', '23 * * * *', 'select public.purge_exam_voice()');

-- Permisos ------------------------------------------------------------------------------------------------------

-- Lo nuevo, solo para service_role. Lo recreado (`exam_eligibility`, `exam_questions`, `exam_status`, `exam_claim`,
-- `exam_ai_room`) conserva sus permisos: `create or replace` con la misma firma.
revoke all on function public.exam_voice_path(uuid, uuid, integer, integer) from public, anon, authenticated;
revoke all on function public.exam_voice_takes(uuid, uuid, integer) from public, anon, authenticated;
revoke all on function public.exam_voice_take(uuid, uuid, integer, boolean) from public, anon, authenticated;
revoke all on function public.exam_save_transcript(uuid, integer, text, jsonb, uuid) from public, anon, authenticated;
revoke all on function public.exam_voice_expired() from public, anon, authenticated;
revoke all on function public.purge_exam_voice() from public, anon, authenticated;

grant execute on function public.exam_voice_path(uuid, uuid, integer, integer) to service_role;
grant execute on function public.exam_voice_takes(uuid, uuid, integer) to service_role;
grant execute on function public.exam_voice_take(uuid, uuid, integer, boolean) to service_role;
grant execute on function public.exam_save_transcript(uuid, integer, text, jsonb, uuid) to service_role;
grant execute on function public.exam_voice_expired() to service_role;
grant execute on function public.purge_exam_voice() to service_role;
