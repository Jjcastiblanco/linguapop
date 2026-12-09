-- Eventos del servidor, validador por temas y época de datos (iniciativa currículo A1–C2, épica motor de
-- niveles, historia 2; AD-21, AD-33, AD-34).
--
-- AD-34: `progress_events_validate` deja de tener reglas propias y pasa a ser un despachador. Toma el candado
-- por persona, ignora el reenvío de un id ya guardado y llama, en orden, a un validador por tema con la firma
-- `(p_event public.progress_events) returns public.progress_events`. Cada épica es dueña de su validador y solo
-- agrega su línea al despachador (`new := public.progress_events_validate_<tema>(new);`), sin copiar cuerpos
-- ajenos. `funciones-recreadas.test.sql` verifica que cada validador siga registrado.
--
-- AD-21: los eventos `server.*` (y cualquiera con `source = 'server'`) los escribe solo el servidor, con
-- `insert_server_event`, ejecutable únicamente por `service_role`. Esa función es `security definer` (dueño
-- `postgres`), así que dentro de ella los disparadores corren como `postgres`; un insert directo de la app
-- (`authenticated`), sin sesión (`anon`) o de `service_role` corre con ese rol y se rechaza.
-- Ojo: esa verificación es una lista de roles negados sobre `current_user`. Toda función `security definer`
-- futura que inserte en `progress_events` debe fijar ella misma `type` y `source`, o una persona podría
-- colar un `server.*` a través de ella.
--
-- AD-33: hay una época de datos global (una fila, semilla 1) y cada evento lleva la suya (`data_epoch`; la app
-- actual no la manda y cuenta como 1). Un evento de una época anterior falla con PT409 (409: definitivo para la
-- app) y uno de una época futura con 23514. La época va antes que los límites: un evento viejo recibe PT409 y
-- no PT429, que la app reintentaría sin fin. Subir la época es trabajo de la épica 9.
--
-- Uso desde el editor SQL del panel (rol postgres, dueño de la función):
--   select public.insert_server_event(id, 'server.level_passed@1', '{"level":"A1"}')
--   from auth.users where email = '<correo>';
-- Ver `supabase/guiones/nivel-aprobado-de-prueba.sql`.

-- Columnas ---------------------------------------------------------------------------------------

alter table public.progress_events
  add column data_epoch integer not null default 1 check (data_epoch >= 1);

alter table public.progress_events drop constraint progress_events_source_check;
alter table public.progress_events
  add constraint progress_events_source_check check (source in ('app', 'legacy', 'server'));

-- Época global -----------------------------------------------------------------------------------

-- Una sola fila (la clave solo admite `true`). Ningún cliente la lee ni la escribe.
create table public.data_epoch (
  singleton boolean primary key default true check (singleton),
  epoch integer not null check (epoch >= 1)
);

alter table public.data_epoch enable row level security;
revoke all on table public.data_epoch from public, anon, authenticated, service_role;

insert into public.data_epoch (singleton, epoch) values (true, 1);

-- Usuario del evento ----------------------------------------------------------------------------

-- El usuario lo pone el servidor desde la sesión; ni la columna ni el payload lo deciden (AD-6). Única
-- excepción: un evento del servidor insertado fuera de los roles de clientes (dentro de `insert_server_event`
-- o desde el editor SQL) conserva el `user_id` dado, porque ahí no hay sesión. Es la misma condición con que
-- `progress_events_validate_server` lo acepta.
create or replace function public.progress_events_set_user() returns trigger
  language plpgsql
  set search_path = ''
as $$
begin
  if not (
    (new.type ilike 'server.%' or new.source = 'server')
    and current_user not in ('anon', 'authenticated', 'service_role')
  ) then
    new.user_id := auth.uid();
  end if;
  new.payload := new.payload - 'user_id';
  new.received_at := now();
  return new;
end;
$$;

-- Validador: eventos del servidor (épica motor de niveles, AD-21) ---------------------------------

create function public.progress_events_validate_server(p_event public.progress_events)
  returns public.progress_events
  language plpgsql
  set search_path = ''
as $$
begin
  -- Sin `security definer`: `current_user` es el rol que inserta.
  if (p_event.type ilike 'server.%' or p_event.source = 'server')
    and current_user in ('anon', 'authenticated', 'service_role') then
    raise exception 'este evento solo lo escribe el servidor' using errcode = '23514';
  end if;
  return p_event;
end;
$$;

-- Validador: época de datos (épica motor de niveles, AD-33) ---------------------------------------

create function public.progress_events_validate_epoch(p_event public.progress_events)
  returns public.progress_events
  language plpgsql
  security definer
  set search_path = ''
as $$
declare
  v_epoch integer;
begin
  -- `security definer` solo para leer la época global, que ningún cliente lee.
  select coalesce((select e.epoch from public.data_epoch e), 1) into v_epoch;
  if p_event.data_epoch < v_epoch then
    raise exception 'el evento es de una época de datos anterior' using errcode = 'PT409';
  end if;
  if p_event.data_epoch > v_epoch then
    raise exception 'el evento es de una época de datos que no existe' using errcode = '23514';
  end if;
  return p_event;
end;
$$;

-- Validador: límites de los eventos de la app (épicas 7, 10 y 11) -----------------------------------

-- Cuerpo de `progress_events_validate` de 20261116 sin el candado ni el reenvío, que hace el despachador.
-- Sin cambios de comportamiento. No se aplica a eventos del servidor: no los manda la app y su payload lo
-- validan las épicas 2–3.
create function public.progress_events_validate_limits(p_event public.progress_events)
  returns public.progress_events
  language plpgsql
  set search_path = ''
as $$
declare
  -- Tope de XP por evento: el mayor premio real es una sesión cronometrada (40 aciertos × 5 = 200).
  max_xp_event constant integer := 250;
  -- Tope de XP por día y persona: unas 25 lecciones perfectas.
  max_xp_day constant integer := 3000;
  -- Eventos por día y persona; frena el llenado de la base con cuentas de guiones. Al pasarse se
  -- responde 429 (PT429): no es un rechazo definitivo y el cliente reintenta al día siguiente.
  max_events_day constant integer := 5000;
  -- Eventos que una cuenta puede guardar en total (aceptados y rechazados). Los eventos sin `xp` no se
  -- borran nunca (AD-6) y, con el tope diario, una cuenta de guiones llenaría ~1,9 MB al día de los 500 MB del
  -- plan gratis. Unos 4 años de uso diario; pasado el tope el servidor responde 429 y el cliente los
  -- conserva pendientes (spike 10.4).
  max_events_total constant integer := 20000;
  -- Tamaño de `progress_events` (con índices) a partir del cual no se guardan eventos nuevos: la mitad de los
  -- 500 MB del plan gratis, para dejar margen a la liga, a Auth y a los índices de las demás tablas.
  max_table_bytes bigint := 262144000;
  max_table_setting text;
  max_payload_bytes integer;
  day_start timestamptz := date_trunc('day', now() at time zone 'utc') at time zone 'utc';
  xp_text text;
  v_xp integer;
  xp_today bigint;
begin
  if p_event.type ilike 'server.%' or p_event.source = 'server' then
    return p_event;
  end if;

  -- Freno global: la tabla pesa demasiado para todas las cuentas. `pg_total_relation_size` lee metadatos.
  -- El valor sustituto solo cuenta si es un entero; cualquier otro texto se ignora y queda el de la constante.
  max_table_setting := current_setting('linguapop.max_events_bytes', true);
  if max_table_setting ~ '^[0-9]{1,15}$' then
    max_table_bytes := max_table_setting::bigint;
  end if;
  if pg_total_relation_size('public.progress_events') >= max_table_bytes then
    raise exception 'la base está llena, reintenta más tarde' using errcode = 'PT429';
  end if;

  -- Rechazos que no se guardan: el evento no cabe en las reglas de la tabla.
  max_payload_bytes := case when p_event.type = 'legacy_imported@1' then 65536 else 8192 end;
  if octet_length(p_event.payload::text) > max_payload_bytes then
    raise exception 'el evento es demasiado grande' using errcode = '23514';
  end if;
  -- La importación heredada es única por cuenta (el id se deriva de la cuenta).
  if p_event.type = 'legacy_imported@1' and exists (
    select 1 from public.progress_events
    where user_id = p_event.user_id and type = 'legacy_imported@1'
  ) then
    raise exception 'ya hay una importación heredada' using errcode = '23514';
  end if;
  if char_length(p_event.content_version) > 20 then
    raise exception 'la versión del contenido es demasiado larga' using errcode = '23514';
  end if;
  if (
    select count(*) from public.progress_events
    where user_id = p_event.user_id and received_at >= day_start
  ) >= max_events_day then
    raise exception 'demasiados eventos hoy' using errcode = 'PT429';
  end if;
  -- Se acota con `limit` para no recorrer más filas de las necesarias.
  if (
    select count(*) from (
      select 1 from public.progress_events where user_id = p_event.user_id limit max_events_total
    ) as guardados
  ) >= max_events_total then
    raise exception 'demasiados eventos guardados' using errcode = 'PT429';
  end if;

  -- El estado lo decide solo el servidor, aunque el cliente mande otro.
  p_event.status := 'accepted';
  p_event.rejection_reason := null;

  if p_event.type in ('session_completed@1', 'call_completed@1', 'chest_opened@1')
    and p_event.payload ? 'xp' then
    xp_text := p_event.payload ->> 'xp';
    if jsonb_typeof(p_event.payload -> 'xp') <> 'number' or xp_text !~ '^[0-9]{1,9}$' then
      p_event.status := 'rejected';
      p_event.rejection_reason := 'xp_invalido';
    else
      v_xp := xp_text::integer;
      if v_xp > max_xp_event then
        p_event.status := 'rejected';
        p_event.rejection_reason := 'xp_sobre_el_tope_del_evento';
      else
        select coalesce(sum((payload ->> 'xp')::integer), 0) into xp_today
        from public.progress_events
        where user_id = p_event.user_id
          and status = 'accepted'
          and received_at >= day_start
          and type in ('session_completed@1', 'call_completed@1', 'chest_opened@1')
          and jsonb_typeof(payload -> 'xp') = 'number'
          and (payload ->> 'xp') ~ '^[0-9]{1,9}$';
        if xp_today + v_xp > max_xp_day then
          p_event.status := 'rejected';
          p_event.rejection_reason := 'xp_sobre_el_tope_del_dia';
        end if;
      end if;
    end if;
  end if;
  return p_event;
end;
$$;

-- Los validadores los llama el disparador con el rol que inserta, así que ese rol necesita ejecutarlos.
-- Llamarlos directo no guarda nada: el de límites corre con RLS y el de época solo revela la época global.
revoke all on function public.progress_events_validate_server(public.progress_events) from public, anon, authenticated, service_role;
revoke all on function public.progress_events_validate_epoch(public.progress_events) from public, anon, authenticated, service_role;
revoke all on function public.progress_events_validate_limits(public.progress_events) from public, anon, authenticated, service_role;
grant execute on function public.progress_events_validate_server(public.progress_events) to authenticated, service_role;
grant execute on function public.progress_events_validate_epoch(public.progress_events) to authenticated, service_role;
grant execute on function public.progress_events_validate_limits(public.progress_events) to authenticated, service_role;

-- Despachador (AD-34) ----------------------------------------------------------------------------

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

  -- Un validador por tema, cada uno de su épica. Orden: quién escribe, época, límites.
  new := public.progress_events_validate_server(new);
  new := public.progress_events_validate_epoch(new);
  new := public.progress_events_validate_limits(new);
  return new;
end;
$$;

-- Inserción de eventos del servidor (AD-21) -------------------------------------------------------

-- Inserta un evento `server.*` para una cuenta. Reintentar con el mismo `p_id` no duplica ni falla. No valida
-- el payload de cada tipo (épicas 2–3). Devuelve el id.
create function public.insert_server_event(
  p_user_id uuid,
  p_type text,
  p_payload jsonb,
  p_occurred_at timestamptz default now(),
  p_id uuid default gen_random_uuid()
) returns uuid
  language plpgsql
  security definer
  set search_path = ''
as $$
declare
  v_rows integer;
begin
  if p_type is null or p_type not like 'server.%@%' then
    raise exception 'solo se insertan eventos server.*' using errcode = '23514';
  end if;
  insert into public.progress_events (
    id, user_id, type, payload, occurred_at, content_version, source, data_epoch, status, rejection_reason
  )
  values (
    p_id, p_user_id, p_type, p_payload, p_occurred_at, '0', 'server',
    coalesce((select e.epoch from public.data_epoch e), 1), 'accepted', null
  )
  on conflict (id) do nothing;
  get diagnostics v_rows = row_count;
  -- Reintentar con el mismo id es idempotente solo si el id ya es de este mismo evento (cuenta y tipo); si es
  -- de otra cuenta u otro tipo, el evento se perdería en silencio.
  if v_rows = 0 and not exists (
    select 1 from public.progress_events e
    where e.id = p_id and e.user_id = p_user_id and e.type = p_type
  ) then
    raise exception 'el id ya es de otro evento' using errcode = '23505';
  end if;
  return p_id;
end;
$$;

revoke all on function public.insert_server_event(uuid, text, jsonb, timestamptz, uuid) from public, anon, authenticated;
grant execute on function public.insert_server_event(uuid, text, jsonb, timestamptz, uuid) to service_role;
