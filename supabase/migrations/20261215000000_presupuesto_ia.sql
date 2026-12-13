-- Presupuesto de IA en neuronas (épica examen de nivel, historia 4; AD-25, AD-46, AD-50).
--
-- Todo uso de Workers AI se cuenta en `ai_usage` en neuronas estimadas, con apartar y ajustar: antes de llamar, la
-- función aparta lo más que puede costar (`ai_hold`); al terminar, ajusta a lo que cobró el proveedor
-- (`ai_settle`, idempotente). Un aparte sin ajustar cuenta entero hasta que acaba su día (si la función muere en
-- medio). El examen aparta 250 al empezar un intento con escritura o habla, suma lo que cobra cada llamada
-- (`ai_charge`) y libera el resto al finalizar.
--
-- Dos fondos que no se prestan: el del examen (la reserva de `exam_settings`, usos `examen` y `calibrar`) y el
-- del resto (presupuesto − reserva). El presupuesto se cuenta por día UTC (el del plan gratis de Workers AI); el
-- tope por persona de los usos que no son del examen, por día de Bogotá. Lo que cuenta de cada aparte es lo
-- usado si ya se ajustó, o el mayor entre lo apartado y lo usado si no.
--
-- Ningún cliente lee ni escribe estas tablas; las funciones solo las ejecuta `service_role`. Ajustes, por SQL
-- desde el editor del panel (rol postgres), por ejemplo:
--   update public.ai_settings set user_neurons = 3000;
--   update public.exam_settings set ai_reserve = 5000;
--
-- `nova_usage` y `nova_consume_turn` (20261203) quedan sin uso pero no se borran aquí: la función `nova` vieja
-- sigue funcionando entre esta migración y su nueva publicación. Las borra el sweep de la épica.

-- Ajustes ------------------------------------------------------------------------------------------------

-- Una sola fila. Tarifas en neuronas por millón de tokens y por minuto de audio (informe del spike 2.1); su copia
-- para estimar está en `supabase/functions/_shared/ia.ts` (`DEFAULT_RATES`, lo comprueba una prueba).
create table public.ai_settings (
  singleton boolean primary key default true check (singleton),
  -- Presupuesto global por día UTC, incluida la reserva del examen.
  budget_neurons integer not null check (budget_neurons between 0 and 10000000),
  -- Tope por persona y día de Bogotá de los usos que no son del examen (hoy, Nova).
  user_neurons integer not null check (user_neurons between 0 and 10000000),
  -- El aviso a Jhon se abre al llegar a este porcentaje del presupuesto (workflow aviso-presupuesto).
  alert_percent integer not null check (alert_percent between 1 and 100),
  input_per_million numeric not null check (input_per_million >= 0),
  output_per_million numeric not null check (output_per_million >= 0),
  whisper_per_minute numeric not null check (whisper_per_minute >= 0)
);

insert into public.ai_settings (
  budget_neurons, user_neurons, alert_percent, input_per_million, output_per_million, whisper_per_minute
) values (9000, 2500, 80, 26668, 204805, 46.63);

alter table public.ai_settings enable row level security;
revoke all on table public.ai_settings from public, anon, authenticated;

-- Reserva diaria del examen (AD-46, AD-50) y lo que aparta cada intento con escritura o habla.
alter table public.exam_settings
  add column ai_reserve integer not null default 4000 check (ai_reserve between 0 and 10000000),
  add column ai_hold_neurons integer not null default 250 check (ai_hold_neurons between 0 and 100000);

-- Uso ----------------------------------------------------------------------------------------------------

-- Un aparte por fila: de quién, para qué, el día UTC y el de Bogotá en que se apartó (un ajuste tras la
-- medianoche cuenta en el día del aparte), lo apartado y lo usado.
create table public.ai_usage (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  use text not null check (use in ('nova', 'examen', 'calibrar')),
  day_utc date not null,
  day_bogota date not null,
  held integer not null check (held >= 0),
  used integer not null default 0 check (used >= 0),
  created_at timestamptz not null default now(),
  settled_at timestamptz
);

create index ai_usage_day on public.ai_usage (day_utc, use);
create index ai_usage_user_day on public.ai_usage (user_id, day_bogota);

alter table public.ai_usage enable row level security;
revoke all on table public.ai_usage from public, anon, authenticated;

-- El aparte de IA de cada intento del examen; borrar el aparte (limpieza) no toca el intento.
alter table public.exam_attempts
  add column ai_hold_id uuid references public.ai_usage (id) on delete set null;

-- Ayudas -------------------------------------------------------------------------------------------------

-- ¿El uso es del fondo del examen?
create function public.ai_is_exam(p_use text) returns boolean
  language sql
  immutable
  set search_path = ''
as $$
  select p_use in ('examen', 'calibrar')
$$;

-- Neuronas de un uso `{ input_tokens?, output_tokens?, audio_seconds? }` con las tarifas de `ai_settings`,
-- redondeadas hacia arriba. Falta = 0; un valor negativo o que no es número es un error.
create function public.ai_neurons(p_usage jsonb) returns integer
  language plpgsql
  stable
  security definer
  set search_path = ''
as $$
declare
  v_s public.ai_settings;
  v_key text;
begin
  if p_usage is null then
    return 0;
  end if;
  if jsonb_typeof(p_usage) <> 'object' then
    raise exception 'uso inválido' using errcode = '22023';
  end if;
  foreach v_key in array array['input_tokens', 'output_tokens', 'audio_seconds'] loop
    if p_usage ? v_key then
      if jsonb_typeof(p_usage -> v_key) <> 'number' then
        raise exception 'uso inválido' using errcode = '22023';
      elsif (p_usage ->> v_key)::numeric < 0 then
        raise exception 'uso inválido' using errcode = '22023';
      end if;
    end if;
  end loop;
  select * into v_s from public.ai_settings;
  return ceil(
    coalesce((p_usage ->> 'input_tokens')::numeric, 0) * v_s.input_per_million / 1000000
    + coalesce((p_usage ->> 'output_tokens')::numeric, 0) * v_s.output_per_million / 1000000
    + coalesce((p_usage ->> 'audio_seconds')::numeric, 0) * v_s.whisper_per_minute / 60
  )::integer;
end;
$$;

-- Turnos de Nova que le quedan hoy (Bogotá) a la persona: lo que falta para su tope entre 70 neuronas (un turno
-- típico), nunca negativo.
create function public.ai_user_remaining(p_user uuid) returns integer
  language sql
  stable
  security definer
  set search_path = ''
as $$
  select greatest(0, floor((s.user_neurons - coalesce((
      select sum(case when u.settled_at is null then greatest(u.held, u.used) else u.used end)
      from public.ai_usage u
      where u.user_id = p_user and u.day_bogota = (now() at time zone 'America/Bogota')::date
        and not public.ai_is_exam(u.use)), 0)) / 70.0))::integer
  from public.ai_settings s
$$;

-- Aparta `p_neurons` para un uso, o nada. Todos los apartes pasan por un solo candado: dos apartes simultáneos no
-- ven el cupo libre los dos. Fondo del examen: lo de hoy (UTC) de los usos del examen + el aparte ≤ reserva, si
-- no `quota`. Resto: primero el tope de la persona (día de Bogotá, `user`), luego lo de hoy (UTC) de los demás
-- usos + el aparte ≤ presupuesto − reserva (`global`). Devuelve { ok, hold_id, remaining } o { ok: false, reason }.
create function public.ai_take(p_user uuid, p_use text, p_neurons integer) returns jsonb
  language plpgsql
  security definer
  set search_path = ''
as $$
declare
  v_s public.ai_settings;
  v_reserve integer := (select e.ai_reserve from public.exam_settings e);
  v_day_utc date := (now() at time zone 'utc')::date;
  v_day_bog date := (now() at time zone 'America/Bogota')::date;
  v_exam boolean := public.ai_is_exam(p_use);
  v_spent bigint;
  v_id uuid;
begin
  if p_user is null or p_use is null or p_neurons is null or p_neurons < 0 then
    raise exception 'aparte inválido' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('ai_usage', 0));
  select * into v_s from public.ai_settings;

  if not v_exam then
    select coalesce(sum(case when u.settled_at is null then greatest(u.held, u.used) else u.used end), 0)
    into v_spent
    from public.ai_usage u
    where u.user_id = p_user and u.day_bogota = v_day_bog and not public.ai_is_exam(u.use);
    if v_spent + p_neurons > v_s.user_neurons then
      return jsonb_build_object('ok', false, 'reason', 'user');
    end if;
  end if;

  select coalesce(sum(case when u.settled_at is null then greatest(u.held, u.used) else u.used end), 0)
  into v_spent
  from public.ai_usage u
  where u.day_utc = v_day_utc and public.ai_is_exam(u.use) = v_exam;
  if v_exam and v_spent + p_neurons > v_reserve then
    return jsonb_build_object('ok', false, 'reason', 'quota');
  end if;
  if not v_exam and v_spent + p_neurons > greatest(v_s.budget_neurons - v_reserve, 0) then
    return jsonb_build_object('ok', false, 'reason', 'global');
  end if;

  insert into public.ai_usage (user_id, use, day_utc, day_bogota, held)
  values (p_user, p_use, v_day_utc, v_day_bog, p_neurons)
  returning id into v_id;

  -- Lo de hace más de un mes ya no sirve (ni para el aviso ni para revisar costos).
  delete from public.ai_usage where day_utc < v_day_utc - 30;

  return jsonb_build_object('ok', true, 'hold_id', v_id, 'remaining', public.ai_user_remaining(p_user));
end;
$$;

-- Operaciones (service_role) -------------------------------------------------------------------------------

-- Aparta lo más que puede costar una llamada (`p_estimate`, en la forma de `ai_neurons`). Ver `ai_take`.
create function public.ai_hold(p_user uuid, p_use text, p_estimate jsonb) returns jsonb
  language sql
  security definer
  set search_path = ''
as $$
  select public.ai_take(p_user, p_use, public.ai_neurons(p_estimate))
$$;

-- Suma lo que cobró una llamada a un aparte (el examen hace varias por intento). Devuelve lo usado del aparte,
-- o null si no existe.
create function public.ai_charge(p_hold uuid, p_usage jsonb) returns integer
  language sql
  security definer
  set search_path = ''
as $$
  update public.ai_usage set used = used + public.ai_neurons(p_usage)
  where id = p_hold
  returning used
$$;

-- Ajusta un aparte de la persona: suma `p_usage` a lo usado y lo cierra; desde ahí cuenta solo lo usado. Solo la
-- primera vez y solo un aparte suyo: repetirlo o pasar uno ajeno no descuenta nada. Devuelve { settled,
-- remaining } con los turnos de Nova que le quedan hoy.
create function public.ai_settle(p_user uuid, p_hold uuid, p_usage jsonb) returns jsonb
  language plpgsql
  security definer
  set search_path = ''
as $$
declare
  v_neurons integer := public.ai_neurons(p_usage);
  v_id uuid;
begin
  update public.ai_usage set used = used + v_neurons, settled_at = now()
  where id = p_hold and user_id = p_user and settled_at is null
  returning id into v_id;
  return jsonb_build_object('settled', v_id is not null, 'remaining', public.ai_user_remaining(p_user));
end;
$$;

-- Uso del día UTC `p_day` de todos (para el aviso del 80 %): presupuesto, reserva, lo usado, lo apartado sin usar
-- todavía, el total que cuenta, su porcentaje y si llegó al umbral de `ai_settings.alert_percent`.
create function public.ai_budget_status(p_day date default (now() at time zone 'utc')::date) returns jsonb
  language sql
  stable
  security definer
  set search_path = ''
as $$
  with t as (
    select
      coalesce(sum(u.used), 0)::bigint as used,
      coalesce(sum(case when u.settled_at is null then greatest(u.held - u.used, 0) else 0 end), 0)::bigint as held
    from public.ai_usage u
    where u.day_utc = p_day
  )
  select jsonb_build_object(
    'day', p_day,
    'budget', s.budget_neurons,
    'reserve', (select e.ai_reserve from public.exam_settings e),
    'used', t.used,
    'held', t.held,
    'total', t.used + t.held,
    'percent', case when s.budget_neurons > 0 then floor((t.used + t.held) * 100.0 / s.budget_neurons)::integer else 100 end,
    'alert_percent', s.alert_percent,
    'alert', (t.used + t.held) * 100 >= s.alert_percent::bigint * s.budget_neurons
  )
  from public.ai_settings s, t
$$;

-- Examen: apartar al empezar y liberar al finalizar ---------------------------------------------------------

-- `exam_start` de 20261214 con el aparte de la reserva tras la elegibilidad, bajo el candado de la persona.
create or replace function public.exam_start(p_user uuid, p_mode text default 'examen') returns jsonb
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

  -- Con escritura o habla, aparta el costo de la IA de la reserva del examen (AD-46) y lo liga al intento. Sin
  -- cupo no guarda nada. Va después de la elegibilidad: un intento que no puede empezar no aparta.
  if (v_settings -> 'write' ->> 'count')::integer + (v_settings -> 'speak' ->> 'count')::integer > 0 then
    v_take := public.ai_take(p_user, 'examen', (select s.ai_hold_neurons from public.exam_settings s));
    if (v_take ->> 'ok')::boolean is not true then
      return jsonb_build_object('error', 'quota');
    end if;
    v_hold := (v_take ->> 'hold_id')::uuid;
  end if;

  insert into public.exam_attempts (user_id, mode, level, settings, day, data_epoch, ai_hold_id)
  values (p_user, p_mode, v_level, v_settings, public.exam_today(),
    coalesce((select d.epoch from public.data_epoch d), 1), v_hold)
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

-- `exam_finalize` de 20261214: al calificar, el aparte del intento queda en lo que cobraron sus llamadas.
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

-- Permisos ------------------------------------------------------------------------------------------------

revoke all on function public.ai_is_exam(text) from public, anon, authenticated;
revoke all on function public.ai_neurons(jsonb) from public, anon, authenticated;
revoke all on function public.ai_user_remaining(uuid) from public, anon, authenticated;
revoke all on function public.ai_take(uuid, text, integer) from public, anon, authenticated;
revoke all on function public.ai_hold(uuid, text, jsonb) from public, anon, authenticated;
revoke all on function public.ai_charge(uuid, jsonb) from public, anon, authenticated;
revoke all on function public.ai_settle(uuid, uuid, jsonb) from public, anon, authenticated;
revoke all on function public.ai_budget_status(date) from public, anon, authenticated;

grant execute on function public.ai_is_exam(text) to service_role;
grant execute on function public.ai_neurons(jsonb) to service_role;
grant execute on function public.ai_user_remaining(uuid) to service_role;
grant execute on function public.ai_take(uuid, text, integer) to service_role;
grant execute on function public.ai_hold(uuid, text, jsonb) to service_role;
grant execute on function public.ai_charge(uuid, jsonb) to service_role;
grant execute on function public.ai_settle(uuid, uuid, jsonb) to service_role;
grant execute on function public.ai_budget_status(date) to service_role;
