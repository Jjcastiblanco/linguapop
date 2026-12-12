-- Borrar todo el progreso de una cuenta (ticket 1: «Borrar todo el progreso» no borraba con cuenta).
--
-- `reset_my_progress()` borra todos los eventos de la cuenta de la sesión (también los `server.*`, como los
-- niveles aprobados: la cuenta queda como recién creada), pone en 0 su XP de la liga de esta semana y anota en
-- `profiles.progress_reset_at` el momento del reinicio (o la hora del evento borrado más tardío, si es
-- posterior). No toca la época global (`data_epoch`, AD-33), el perfil, `nova_usage` ni las semanas de liga
-- pasadas.
--
-- Otra pestaña o dispositivo puede tener los eventos borrados en memoria y reenviarlos: sus ids ya no existen y
-- se aceptarían otra vez. El validador `progress_events_validate_reset` (AD-34) rechaza con PT409 (409:
-- definitivo para la app) todo evento de la cuenta con `occurred_at` igual o anterior al reinicio. `occurred_at`
-- es la hora del cliente: un reloj muy atrasado podría rechazar algo hecho justo después (riesgo aceptado).

-- Columna ------------------------------------------------------------------------------------------

-- Nula mientras la cuenta no reinicie su progreso. La lee el validador; ningún cliente la escribe (solo
-- `display_name` es actualizable).
alter table public.profiles add column progress_reset_at timestamptz;

-- Validador: reinicio del progreso de la cuenta -------------------------------------------------

create function public.progress_events_validate_reset(p_event public.progress_events)
  returns public.progress_events
  language plpgsql
  set search_path = ''
as $$
declare
  v_reset_at timestamptz;
begin
  -- Sin `security definer`: con la sesión de la app, la RLS solo deja leer el perfil propio, que es el del
  -- evento (lo pone `progress_events_set_user`). Dentro de `insert_server_event` corre como su dueño.
  select p.progress_reset_at into v_reset_at
  from public.profiles p
  where p.id = p_event.user_id;
  if v_reset_at is not null and p_event.occurred_at <= v_reset_at then
    raise exception 'el evento es anterior al reinicio del progreso' using errcode = 'PT409';
  end if;
  return p_event;
end;
$$;

revoke all on function public.progress_events_validate_reset(public.progress_events) from public, anon, authenticated, service_role;
grant execute on function public.progress_events_validate_reset(public.progress_events) to authenticated, service_role;

-- Despachador (AD-34) ----------------------------------------------------------------------------

-- El de 20261210 con una línea más. El reinicio va antes que los límites: un evento viejo recibe PT409 y no
-- PT429, que la app reintentaría sin fin.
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

  -- Un validador por tema, cada uno de su épica. Orden: quién escribe, época, reinicio, límites.
  new := public.progress_events_validate_server(new);
  new := public.progress_events_validate_epoch(new);
  new := public.progress_events_validate_reset(new);
  new := public.progress_events_validate_limits(new);
  return new;
end;
$$;

-- Reiniciar el progreso propio ---------------------------------------------------------------------

-- Corre con los permisos de su dueño (como `delete_my_account`): un cliente no puede borrar eventos, y solo
-- reinicia la cuenta de su propia sesión, nunca otra.
create function public.reset_my_progress() returns void
  language plpgsql
  security definer
  set search_path = ''
as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then
    raise exception 'se necesita una sesión abierta' using errcode = '28000';
  end if;
  -- El mismo candado por persona que el despachador: una inserción en curso confirma antes (y se borra
  -- aquí) o espera y ve la marca del reinicio.
  perform pg_advisory_xact_lock(hashtextextended(uid::text, 0));

  -- La marca cubre también lo borrado con hora futura (reloj del cliente adelantado): si no, otra pestaña
  -- lo reenviaría y se aceptaría. Se calcula antes de borrar.
  update public.profiles
  set progress_reset_at = greatest(
    now(),
    (select max(e.occurred_at) from public.progress_events e where e.user_id = uid)
  )
  where id = uid;
  delete from public.progress_events where user_id = uid;
  -- El disparador de la liga solo suma al insertar: borrar los eventos no resta su XP.
  update public.league_members
  set weekly_xp = 0
  where user_id = uid
    and week_start = public.league_week_start(now())
    and weekly_xp <> 0;
end;
$$;

revoke all on function public.reset_my_progress() from public, anon, authenticated;
grant execute on function public.reset_my_progress() to authenticated;
