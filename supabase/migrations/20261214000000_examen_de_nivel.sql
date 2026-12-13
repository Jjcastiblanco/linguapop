-- Examen de nivel: tracer con la sección de lectura (iniciativa currículo A1–C2, épica examen de nivel,
-- historia 2; AD-38..AD-42, AD-47, AD-49..AD-51).
--
-- El servidor es la autoridad del examen: sortea, guarda, califica y escribe el nivel. Ningún cliente lee ni
-- escribe estas tablas; la función `examen` (service_role) llama a las funciones `exam_*` de abajo. La única
-- excepción es `exam_load_bank`, que corre con la sesión de un publicador y solo devuelve conteos.
--
-- Ciclo del intento (AD-39): abierto → enviado | vencido → calificando (arriendo) → calificado. Cada transición
-- es una función que cambia el estado solo desde el de origen, bajo el candado por persona del despachador de
-- eventos (`pg_advisory_xact_lock(hashtextextended(user_id::text, 0))`). Un índice único parcial deja un solo
-- intento no final por persona y modo. No hay tarea programada: cada operación vence primero los intentos
-- abiertos de un día de Bogotá anterior.
--
-- La clave de cada pregunta vive en `exam_item_keys` y nunca sale de estas funciones: `exam_claim` compara la
-- respuesta con la clave y devuelve solo la nota de cada slot. Las opciones se barajan por slot al sortear y la
-- persona responde con la posición que vio, así el id de la opción tampoco sale.
--
-- Eventos (AD-40): `exam_finalize` guarda la nota y escribe `server.exam_attempt@1` y, si aprobó,
-- `server.level_passed@1` en la misma transacción, con ids UUID v5 calculados aquí. Un intento empezado antes del
-- último reinicio del progreso, o en otra época de datos, se califica sin eventos; un PT409 al escribirlos
-- también deja el intento calificado sin eventos.
--
-- Cargar el banco: `pnpm examen:cargar --archivo <ruta fuera del repo>` (rol publicador). Ajustes, por SQL desde
-- el editor del panel (rol postgres), por ejemplo:
--   update public.exam_settings set read_count = 8;

-- Ajustes (AD-50) -------------------------------------------------------------------------------------

-- Una sola fila. El intento copia los ajustes al empezar. Las habilidades con cantidad 0 no entran en el
-- sorteo, en la regla ni en la verificación de la carga; las historias siguientes las suben por migración.
create table public.exam_settings (
  singleton boolean primary key default true check (singleton),
  read_count integer not null check (read_count between 0 and 50),
  listen_count integer not null check (listen_count between 0 and 50),
  write_count integer not null check (write_count between 0 and 10),
  speak_count integer not null check (speak_count between 0 and 10),
  read_minutes integer not null check (read_minutes between 1 and 180),
  listen_minutes integer not null check (listen_minutes between 1 and 180),
  write_minutes integer not null check (write_minutes between 1 and 180),
  speak_minutes integer not null check (speak_minutes between 1 and 180)
);

insert into public.exam_settings (
  read_count, listen_count, write_count, speak_count,
  read_minutes, listen_minutes, write_minutes, speak_minutes
) values (8, 0, 0, 0, 20, 20, 25, 15);

-- Banco (AD-47) ---------------------------------------------------------------------------------------

-- Preguntas versionadas: (item_key, version) es única y lo publicado no se modifica; la vigente es la de mayor
-- versión. `prompt` es el enunciado ({ passage?, question }) y `options` las opciones con su id; la clave va
-- aparte.
create table public.exam_items (
  id uuid primary key default gen_random_uuid(),
  item_key text not null check (item_key ~ '^[a-z0-9][a-z0-9-]{0,79}$'),
  version integer not null check (version >= 1),
  level text not null check (level in ('A1', 'A2', 'B1', 'B2', 'C1', 'C2')),
  skill text not null check (skill in ('read', 'write', 'listen', 'speak')),
  kind text not null check (kind in ('examen', 'simulacro')),
  prompt jsonb not null check (jsonb_typeof(prompt) = 'object'),
  options jsonb not null check (jsonb_typeof(options) = 'array'),
  created_at timestamptz not null default now(),
  unique (item_key, version)
);

create index exam_items_draw on public.exam_items (level, kind, skill, item_key, version desc);

create table public.exam_item_keys (
  item_id uuid primary key references public.exam_items (id) on delete cascade,
  correct_option text not null
);

-- Intentos (AD-38, AD-39) -------------------------------------------------------------------------------

create table public.exam_attempts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  mode text not null check (mode in ('examen', 'simulacro')),
  level text not null check (level in ('A1', 'A2', 'B1', 'B2', 'C1', 'C2')),
  status text not null default 'abierto'
    check (status in ('abierto', 'enviado', 'vencido', 'calificando', 'calificado', 'pendiente_ia')),
  -- Ajustes copiados al empezar: { read: { count, minutes }, listen: …, write: …, speak: … }.
  settings jsonb not null,
  -- Día de Bogotá en que empezó: un intento abierto de un día anterior vence.
  day date not null,
  started_at timestamptz not null default now(),
  data_epoch integer not null,
  submitted_at timestamptz,
  lease_token uuid,
  lease_until timestamptz,
  scores jsonb,
  passed boolean,
  graded_at timestamptz
);

-- Un solo intento no final por persona y modo.
create unique index exam_attempts_one_open on public.exam_attempts (user_id, mode)
  where status <> 'calificado';
create index exam_attempts_user_day on public.exam_attempts (user_id, mode, day);

-- Respuestas por slot: el slot apunta a la pregunta (id de su versión) y guarda el orden en que se mostraron
-- las opciones, la respuesta (id de la opción) y su nota.
create table public.exam_answers (
  attempt_id uuid not null references public.exam_attempts (id) on delete cascade,
  slot integer not null check (slot >= 1),
  skill text not null check (skill in ('read', 'write', 'listen', 'speak')),
  item_id uuid not null references public.exam_items (id),
  item_version integer not null,
  option_order jsonb not null check (jsonb_typeof(option_order) = 'array'),
  answer text,
  answered_at timestamptz,
  score integer check (score between 0 and 100),
  primary key (attempt_id, slot)
);

create index exam_answers_item on public.exam_answers (item_id);

alter table public.exam_settings enable row level security;
alter table public.exam_items enable row level security;
alter table public.exam_item_keys enable row level security;
alter table public.exam_attempts enable row level security;
alter table public.exam_answers enable row level security;
revoke all on table public.exam_settings from public, anon, authenticated;
revoke all on table public.exam_items from public, anon, authenticated;
revoke all on table public.exam_item_keys from public, anon, authenticated;
revoke all on table public.exam_attempts from public, anon, authenticated;
revoke all on table public.exam_answers from public, anon, authenticated;

-- Interruptor por persona (AD-23, AD-41) ------------------------------------------------------------

-- Como `feature_enabled`, pero para una cuenta dada: la usa el servidor, que no tiene la sesión de la persona.
create function public.feature_enabled_for(p_key text, p_user_id uuid) returns boolean
  language sql
  stable
  security definer
  set search_path = ''
as $$
  select coalesce((select f.enabled from public.feature_flags f where f.key = p_key), false)
    or exists (
      select 1 from public.feature_flag_accounts a
      where a.key = p_key and a.user_id = p_user_id
    )
$$;

-- Nivel (AD-41, AD-49) ---------------------------------------------------------------------------------

-- TU NIVEL a partir de una lista de eventos `server.level_passed` ({ id, level, status, data_epoch,
-- occurred_at }): solo cuentan los aceptados de la época `p_epoch` posteriores a `p_reset_at`, con un nivel
-- válido. Es el siguiente al más alto aprobado; A1 sin ninguno; C2 con C1 o C2 aprobado. Misma regla que
-- `currentLevel` de `packages/domain`: la prueba de paridad corre los dos sobre `levels-casos.json`.
create function public.exam_level_from_events(
  p_events jsonb,
  p_epoch integer,
  p_reset_at timestamptz
) returns text
  language sql
  immutable
  set search_path = ''
as $$
  select (array['A1', 'A2', 'B1', 'B2', 'C1', 'C2'])[least(coalesce(max(
      array_position(array['A1', 'A2', 'B1', 'B2', 'C1', 'C2'], e ->> 'level')), 0) + 1, 6)]
  from jsonb_array_elements(coalesce(p_events, '[]'::jsonb)) e
  where e ->> 'status' = 'accepted'
    and (e ->> 'data_epoch')::integer = p_epoch
    and (p_reset_at is null or (e ->> 'occurred_at')::timestamptz > p_reset_at)
    and array_position(array['A1', 'A2', 'B1', 'B2', 'C1', 'C2'], e ->> 'level') is not null
$$;

-- Los `server.level_passed` de una cuenta, en la forma que lee `exam_level_from_events`.
create function public.exam_level_events(p_user uuid) returns jsonb
  language sql
  stable
  security definer
  set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', e.id, 'level', e.payload ->> 'level', 'status', e.status,
      'data_epoch', e.data_epoch, 'occurred_at', e.occurred_at)), '[]'::jsonb)
  from public.progress_events e
  where e.user_id = p_user and e.type = 'server.level_passed@1'
$$;

-- TU NIVEL de una cuenta según el servidor.
create function public.exam_current_level(p_user uuid) returns text
  language sql
  stable
  security definer
  set search_path = ''
as $$
  select public.exam_level_from_events(
    public.exam_level_events(p_user),
    coalesce((select d.epoch from public.data_epoch d), 1),
    (select p.progress_reset_at from public.profiles p where p.id = p_user)
  )
$$;

-- ¿Aprobó C2 la cuenta (época vigente, después del reinicio)? Con C2 aprobado no hay examen.
create function public.exam_c2_passed(p_user uuid) returns boolean
  language sql
  stable
  security definer
  set search_path = ''
as $$
  select exists (
    select 1 from public.progress_events e
    where e.user_id = p_user
      and e.type = 'server.level_passed@1'
      and e.status = 'accepted'
      and e.payload ->> 'level' = 'C2'
      and e.data_epoch = coalesce((select d.epoch from public.data_epoch d), 1)
      and e.occurred_at > coalesce(
        (select p.progress_reset_at from public.profiles p where p.id = p_user), '-infinity')
  )
$$;

-- Ids de los eventos (AD-40) ---------------------------------------------------------------------------

-- Namespace fijo de la épica examen de nivel para los UUID v5.
create function public.exam_event_namespace() returns uuid
  language sql
  immutable
  set search_path = ''
as $$
  select '6f1c9a52-3d7e-4b8a-9e21-5c0d4f7a8b13'::uuid
$$;

-- Id de `server.level_passed@1`: uno por cuenta y nivel, venga del examen, de una apelación o de un guion.
create function public.exam_level_passed_id(p_user uuid, p_level text) returns uuid
  language sql
  immutable
  set search_path = ''
as $$
  select extensions.uuid_generate_v5(public.exam_event_namespace(),
    p_user::text || ':server.level_passed@1:' || p_level)
$$;

-- Id de `server.exam_attempt@1`: uno por intento y revisión.
create function public.exam_attempt_event_id(p_attempt uuid, p_revision integer) returns uuid
  language sql
  immutable
  set search_path = ''
as $$
  select extensions.uuid_generate_v5(public.exam_event_namespace(),
    p_attempt::text || ':server.exam_attempt@1:' || p_revision)
$$;

-- Ayudas internas ---------------------------------------------------------------------------------------

-- Hoy en Bogotá.
create function public.exam_today() returns date
  language sql
  stable
  set search_path = ''
as $$
  select (now() at time zone 'America/Bogota')::date
$$;

-- Cuándo empieza el día siguiente a `p_day` en Bogotá.
create function public.exam_reopens_at(p_day date) returns timestamptz
  language sql
  immutable
  set search_path = ''
as $$
  select ((p_day + 1)::timestamp) at time zone 'America/Bogota'
$$;

-- Los ajustes vigentes en la forma que se copia al intento.
create function public.exam_settings_json() returns jsonb
  language sql
  stable
  security definer
  set search_path = ''
as $$
  select jsonb_build_object(
    'read', jsonb_build_object('count', s.read_count, 'minutes', s.read_minutes),
    'listen', jsonb_build_object('count', s.listen_count, 'minutes', s.listen_minutes),
    'write', jsonb_build_object('count', s.write_count, 'minutes', s.write_minutes),
    'speak', jsonb_build_object('count', s.speak_count, 'minutes', s.speak_minutes))
  from public.exam_settings s
$$;

-- Vence los intentos abiertos de un día de Bogotá anterior. Se llama con el candado de la persona tomado.
create function public.exam_expire(p_user uuid) returns void
  language sql
  security definer
  set search_path = ''
as $$
  update public.exam_attempts
  set status = 'vencido'
  where user_id = p_user and status = 'abierto' and day < public.exam_today()
$$;

-- ¿Puede la cuenta empezar un intento ahora? Devuelve el nivel y, si no puede, por qué. No toma el candado.
-- Orden (AD-41): nivel (C2 aprobado), intento en curso, día gastado, banco suficiente.
create function public.exam_eligibility(p_user uuid, p_mode text) returns jsonb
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
  return jsonb_build_object('level', v_level, 'blocked', null);
end;
$$;

-- Las preguntas de un intento como las ve la persona: enunciado, textos de las opciones en el orden barajado y
-- la posición elegida. Sin clave, sin ids de pregunta ni de opción.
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
      'options', (
        select jsonb_agg((
          select o ->> 'text' from jsonb_array_elements(i.options) o where o ->> 'id' = ord.id
        ) order by ord.n)
        from jsonb_array_elements_text(a.option_order) with ordinality as ord(id, n)
      ),
      'answer', (
        select (ord.n - 1)::integer
        from jsonb_array_elements_text(a.option_order) with ordinality as ord(id, n)
        where ord.id = a.answer
      )
    ) order by a.slot), '[]'::jsonb)
  from public.exam_answers a
  join public.exam_items i on i.id = a.item_id
  where a.attempt_id = p_attempt
$$;

-- Operaciones de la función `examen` (service_role) ------------------------------------------------------

-- `estado`: vence lo abierto de días anteriores y devuelve nivel, si puede empezar, el intento en curso (con
-- sus preguntas si está abierto), el último resultado de hoy y las secciones. `pending` lista los intentos que
-- la función debe calificar (enviados, vencidos o con el arriendo vencido).
create function public.exam_status(p_user uuid, p_mode text default 'examen') returns jsonb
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
  v_elig := public.exam_eligibility(p_user, p_mode);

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
          or (a.status = 'calificando' and a.lease_until < now()))
    )
  );
end;
$$;

-- `empezar`: bajo el candado de la persona vence lo viejo, comprueba interruptor y elegibilidad, sortea y
-- guarda el intento con sus preguntas fijadas. Devuelve { attempt_id } o { error, detalle?, reopens_at? }.
create function public.exam_start(p_user uuid, p_mode text default 'examen') returns jsonb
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
begin
  if p_mode is distinct from 'examen' then
    return jsonb_build_object('error', 'invalid');
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_user::text, 0));
  perform public.exam_expire(p_user);
  if not public.feature_enabled_for('curriculo_nuevo', p_user) then
    return jsonb_build_object('error', 'flag_off');
  end if;
  v_elig := public.exam_eligibility(p_user, p_mode);
  if v_elig -> 'blocked' <> 'null'::jsonb then
    return jsonb_strip_nulls(jsonb_build_object(
      'error', v_elig ->> 'blocked', 'detalle', v_elig -> 'detalle', 'reopens_at', v_elig -> 'reopens_at'));
  end if;
  v_level := v_elig ->> 'level';

  insert into public.exam_attempts (user_id, mode, level, settings, day, data_epoch)
  values (p_user, p_mode, v_level, v_settings, public.exam_today(),
    coalesce((select d.epoch from public.data_epoch d), 1))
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
      values (v_attempt, v_slot, v_skill, v_item.id, v_item.version, (
        select jsonb_agg(o ->> 'id' order by random()) from jsonb_array_elements(v_item.options) o
      ));
    end loop;
  end loop;

  return jsonb_build_object('attempt_id', v_attempt);
end;
$$;

-- `responder`: guarda la opción elegida (posición en el orden mostrado) de un slot de un intento abierto de
-- hoy. Se puede cambiar mientras siga abierto. Solo confirma: no dice si acertó.
create function public.exam_answer(p_user uuid, p_attempt uuid, p_slot integer, p_choice integer)
  returns jsonb
  language plpgsql
  security definer
  set search_path = ''
as $$
declare
  v_order jsonb;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_user::text, 0));
  perform public.exam_expire(p_user);
  if not exists (
    select 1 from public.exam_attempts a
    where a.id = p_attempt and a.user_id = p_user and a.status = 'abierto'
  ) then
    return jsonb_build_object('error', 'invalid', 'detalle', 'cerrado');
  end if;
  select an.option_order into v_order from public.exam_answers an
  where an.attempt_id = p_attempt and an.slot = p_slot;
  if v_order is null or p_choice is null or p_choice < 0 or p_choice >= jsonb_array_length(v_order) then
    return jsonb_build_object('error', 'invalid');
  end if;
  update public.exam_answers
  set answer = v_order ->> p_choice, answered_at = now()
  where attempt_id = p_attempt and slot = p_slot;
  return jsonb_build_object('ok', true);
end;
$$;

-- `enviar`: un intento abierto pasa a enviado. Si ya no está abierto no hace nada (doble envío, otra pestaña).
-- Devuelve el estado del intento.
create function public.exam_submit(p_user uuid, p_attempt uuid) returns jsonb
  language plpgsql
  security definer
  set search_path = ''
as $$
declare
  v_status text;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_user::text, 0));
  perform public.exam_expire(p_user);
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

-- Toma el arriendo para calificar un intento enviado o vencido (o en calificación con el arriendo vencido).
-- Califica por clave las respuestas de lectura y escucha que aún no tienen nota (una sola vez) y devuelve el
-- arriendo, los ajustes copiados y la nota de cada slot. Sin arriendo devuelve { error: 'not_claimable' }.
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
  set status = 'calificando', lease_token = v_lease, lease_until = now() + interval '60 seconds'
  where id = p_attempt
    and (status in ('enviado', 'vencido') or (status = 'calificando' and lease_until < now()))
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
    'answers', (
      select coalesce(jsonb_agg(jsonb_build_object('slot', an.slot, 'skill', an.skill, 'score', an.score)
        order by an.slot), '[]'::jsonb)
      from public.exam_answers an where an.attempt_id = p_attempt
    )
  );
end;
$$;

-- Guarda la nota calculada en la función (regla de `_shared`, AD-49) y escribe los eventos, todo en una
-- transacción. Solo desde `calificando` con el arriendo dado: un segundo `finalize` (otra pestaña, arriendo
-- vencido y retomado) no hace nada. Devuelve { ok, events } o { error: 'lease' }.
create function public.exam_finalize(p_attempt uuid, p_scores jsonb, p_passed boolean, p_lease uuid)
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
  update public.exam_attempts
  set status = 'calificado', scores = p_scores, passed = p_passed, graded_at = now(),
    lease_token = null, lease_until = null
  where id = p_attempt and status = 'calificando' and lease_token = p_lease
  returning * into v_row;
  if v_row.id is null then
    return jsonb_build_object('error', 'lease');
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

-- Carga preguntas con la sesión de un publicador. `p_bank` = { items: [{ id, version, level, skill, kind,
-- passage?, question, options: [{ id, text }], answer }] }. Solo inserta versiones nuevas: una (id, versión) ya
-- cargada con el mismo contenido se salta, con otro contenido es un error (hay que subir la versión). Después
-- verifica, en la misma transacción, que examen y simulacro no se cruzan y que cada nivel y tipo con preguntas
-- tiene al menos 3 veces lo que pide un intento en cada habilidad con cantidad > 0; si falla, revierte todo.
-- Devuelve conteos, nunca contenido.
create function public.exam_load_bank(p_bank jsonb) returns jsonb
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
    v_options := v_item -> 'options';
    v_answer := v_item ->> 'answer';
    if v_key is null or jsonb_typeof(v_item -> 'question') is distinct from 'string'
      or coalesce(v_item ->> 'kind', '') not in ('examen', 'simulacro')
      or coalesce(v_item ->> 'skill', '') not in ('read', 'listen', 'write', 'speak')
      or coalesce(v_item ->> 'level', '') not in ('A1', 'A2', 'B1', 'B2', 'C1', 'C2')
      or jsonb_typeof(v_options) is distinct from 'array' or jsonb_array_length(v_options) < 2
      or exists (
        select 1 from jsonb_array_elements(v_options) o
        where jsonb_typeof(o -> 'id') is distinct from 'string' or jsonb_typeof(o -> 'text') is distinct from 'string'
      )
      or (select count(distinct o ->> 'id') from jsonb_array_elements(v_options) o) <> jsonb_array_length(v_options)
      or not exists (select 1 from jsonb_array_elements(v_options) o where o ->> 'id' = v_answer)
      or (v_item ? 'passage' and jsonb_typeof(v_item -> 'passage') is distinct from 'string') then
      raise exception 'la pregunta % no tiene la forma esperada', coalesce(v_key, '?') using errcode = '22023';
    end if;
    v_prompt := jsonb_strip_nulls(jsonb_build_object('passage', v_item -> 'passage', 'question', v_item -> 'question'));

    select * into v_existing from public.exam_items i where i.item_key = v_key and i.version = v_version;
    if v_existing.id is not null then
      if v_existing.prompt <> v_prompt or v_existing.options <> v_options
        or v_existing.level <> v_item ->> 'level' or v_existing.skill <> v_item ->> 'skill'
        or v_existing.kind <> v_item ->> 'kind'
        or (select k.correct_option from public.exam_item_keys k where k.item_id = v_existing.id) <> v_answer then
        raise exception 'la pregunta % versión % ya está cargada con otro contenido: sube la versión', v_key, v_version
          using errcode = '23505';
      end if;
      v_same := v_same + 1;
      continue;
    end if;
    insert into public.exam_items (item_key, version, level, skill, kind, prompt, options)
    values (v_key, v_version, v_item ->> 'level', v_item ->> 'skill', v_item ->> 'kind', v_prompt, v_options)
    returning id into v_id;
    insert into public.exam_item_keys (item_id, correct_option) values (v_id, v_answer);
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

-- Validador: eventos del examen (AD-34, AD-40) ---------------------------------------------------------

-- Forma de `server.level_passed@1` ({ level, attempt_id? }) y `server.exam_attempt@1`. No exige un
-- `level_passed` por nivel ni id v5: staging y producción ya tienen eventos del guion con id aleatorio.
create function public.progress_events_validate_examen(p_event public.progress_events)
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

revoke all on function public.progress_events_validate_examen(public.progress_events) from public, anon, authenticated, service_role;
grant execute on function public.progress_events_validate_examen(public.progress_events) to authenticated, service_role;

-- Despachador (AD-34) ----------------------------------------------------------------------------

-- El de 20261212 con una línea más. El examen va antes que los límites, que no miran eventos del servidor.
create or replace function public.progress_events_validate() returns trigger
  language plpgsql
  set search_path = ''
as $$
begin
  -- Una persona inserta de una en una: sin esto, peticiones en paralelo no ven las filas de las
  -- demás y se pasan de los topes.
  perform pg_advisory_xact_lock(hashtextextended(new.user_id::text, 0));
  -- Reenviar un id ya guardado no hace nada (la inserción lo ignora); no debe fallar por los validadores.
  if exists (select 1 from public.progress_events where id = new.id) then
    return new;
  end if;

  -- Un validador por tema, cada uno de su épica. Orden: quién escribe, época, reinicio, examen, límites.
  new := public.progress_events_validate_server(new);
  new := public.progress_events_validate_epoch(new);
  new := public.progress_events_validate_reset(new);
  new := public.progress_events_validate_examen(new);
  new := public.progress_events_validate_limits(new);
  return new;
end;
$$;

-- Permisos ------------------------------------------------------------------------------------------------

-- Todo lo nuevo, solo para service_role (la función `examen`); la carga del banco, para sesiones (el rol lo
-- comprueba ella misma).
revoke all on function public.feature_enabled_for(text, uuid) from public, anon, authenticated;
revoke all on function public.exam_level_from_events(jsonb, integer, timestamptz) from public, anon, authenticated;
revoke all on function public.exam_level_events(uuid) from public, anon, authenticated;
revoke all on function public.exam_current_level(uuid) from public, anon, authenticated;
revoke all on function public.exam_c2_passed(uuid) from public, anon, authenticated;
revoke all on function public.exam_event_namespace() from public, anon, authenticated;
revoke all on function public.exam_level_passed_id(uuid, text) from public, anon, authenticated;
revoke all on function public.exam_attempt_event_id(uuid, integer) from public, anon, authenticated;
revoke all on function public.exam_today() from public, anon, authenticated;
revoke all on function public.exam_reopens_at(date) from public, anon, authenticated;
revoke all on function public.exam_settings_json() from public, anon, authenticated;
revoke all on function public.exam_expire(uuid) from public, anon, authenticated;
revoke all on function public.exam_eligibility(uuid, text) from public, anon, authenticated;
revoke all on function public.exam_questions(uuid) from public, anon, authenticated;
revoke all on function public.exam_status(uuid, text) from public, anon, authenticated;
revoke all on function public.exam_start(uuid, text) from public, anon, authenticated;
revoke all on function public.exam_answer(uuid, uuid, integer, integer) from public, anon, authenticated;
revoke all on function public.exam_submit(uuid, uuid) from public, anon, authenticated;
revoke all on function public.exam_claim(uuid) from public, anon, authenticated;
revoke all on function public.exam_finalize(uuid, jsonb, boolean, uuid) from public, anon, authenticated;
revoke all on function public.exam_load_bank(jsonb) from public, anon, authenticated;

grant execute on function public.feature_enabled_for(text, uuid) to service_role;
grant execute on function public.exam_level_from_events(jsonb, integer, timestamptz) to service_role;
grant execute on function public.exam_level_events(uuid) to service_role;
grant execute on function public.exam_current_level(uuid) to service_role;
grant execute on function public.exam_c2_passed(uuid) to service_role;
grant execute on function public.exam_event_namespace() to service_role;
grant execute on function public.exam_level_passed_id(uuid, text) to service_role;
grant execute on function public.exam_attempt_event_id(uuid, integer) to service_role;
grant execute on function public.exam_today() to service_role;
grant execute on function public.exam_reopens_at(date) to service_role;
grant execute on function public.exam_settings_json() to service_role;
grant execute on function public.exam_expire(uuid) to service_role;
grant execute on function public.exam_eligibility(uuid, text) to service_role;
grant execute on function public.exam_questions(uuid) to service_role;
grant execute on function public.exam_status(uuid, text) to service_role;
grant execute on function public.exam_start(uuid, text) to service_role;
grant execute on function public.exam_answer(uuid, uuid, integer, integer) to service_role;
grant execute on function public.exam_submit(uuid, uuid) to service_role;
grant execute on function public.exam_claim(uuid) to service_role;
grant execute on function public.exam_finalize(uuid, jsonb, boolean, uuid) to service_role;
grant execute on function public.exam_load_bank(jsonb) to authenticated;
