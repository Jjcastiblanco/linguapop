-- Uso de Nova con IA (épica 14, historia 14.2).
--
-- La función `nova` cuenta los turnos antes de llamar al proveedor: 20 por persona y día de Colombia
-- (America/Bogota) y 300 entre todas las personas por día UTC (el día del plan gratis de Workers AI). Solo se
-- guarda el conteo, nunca el texto. Las tablas no tienen políticas: ningún cliente las lee ni las escribe, y las
-- dos funciones solo las ejecuta `service_role` (la función `nova` en el servidor). Borrar la cuenta borra su uso.

create table public.nova_usage (
  user_id uuid not null references auth.users (id) on delete cascade,
  day date not null,
  turns integer not null default 0 check (turns >= 0),
  primary key (user_id, day)
);

create table public.nova_usage_global (
  day date primary key,
  turns integer not null default 0 check (turns >= 0)
);

alter table public.nova_usage enable row level security;
alter table public.nova_usage_global enable row level security;

revoke all on public.nova_usage, public.nova_usage_global from public, anon, authenticated;

-- Consume un turno de la persona y uno global, o ninguno. Devuelve `{"ok": true, "remaining": n}` (turnos que le
-- quedan hoy a la persona) o `{"ok": false, "reason": "user" | "global"}`. Cada contador sube con una sola
-- sentencia que bloquea su fila: dos peticiones simultáneas con 19 turnos usados no pasan las dos.
create function public.nova_consume_turn(p_user uuid) returns jsonb
  language plpgsql
  security definer
  set search_path = ''
as $$
declare
  max_user constant integer := 20;
  max_global constant integer := 300;
  v_day date := (now() at time zone 'America/Bogota')::date;
  v_day_utc date := (now() at time zone 'utc')::date;
  v_user_turns integer;
  v_global_turns integer;
begin
  if p_user is null then
    raise exception 'falta la persona' using errcode = '22004';
  end if;

  insert into public.nova_usage as u (user_id, day, turns)
  values (p_user, v_day, 1)
  on conflict (user_id, day) do update set turns = u.turns + 1
    where u.turns < max_user
  returning u.turns into v_user_turns;
  if v_user_turns is null then
    return jsonb_build_object('ok', false, 'reason', 'user');
  end if;

  insert into public.nova_usage_global as g (day, turns)
  values (v_day_utc, 1)
  on conflict (day) do update set turns = g.turns + 1
    where g.turns < max_global
  returning g.turns into v_global_turns;
  if v_global_turns is null then
    -- Sin cupo global el turno de la persona no cuenta.
    update public.nova_usage set turns = turns - 1 where user_id = p_user and day = v_day;
    return jsonb_build_object('ok', false, 'reason', 'global');
  end if;

  -- Los días pasados ya no sirven: cada tabla guarda solo lo reciente.
  delete from public.nova_usage where user_id = p_user and day < v_day;
  delete from public.nova_usage_global where day < v_day_utc - 7;

  return jsonb_build_object('ok', true, 'remaining', max_user - v_user_turns);
end;
$$;

-- Devuelve el turno cuando el proveedor falla (error, respuesta vacía o tiempo agotado).
create function public.nova_refund_turn(p_user uuid) returns void
  language plpgsql
  security definer
  set search_path = ''
as $$
declare
  v_day date := (now() at time zone 'America/Bogota')::date;
  v_day_utc date := (now() at time zone 'utc')::date;
begin
  update public.nova_usage set turns = turns - 1
  where user_id = p_user and day = v_day and turns > 0;
  if found then
    update public.nova_usage_global set turns = turns - 1
    where day = v_day_utc and turns > 0;
  end if;
end;
$$;

revoke all on function public.nova_consume_turn(uuid) from public, anon, authenticated;
revoke all on function public.nova_refund_turn(uuid) from public, anon, authenticated;
grant execute on function public.nova_consume_turn(uuid) to service_role;
grant execute on function public.nova_refund_turn(uuid) to service_role;
