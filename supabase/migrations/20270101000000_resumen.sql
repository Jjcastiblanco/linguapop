-- Resumen de un clip con autocorrección (épica práctica de habilidades, historia 7): cuota propia de IA y aviso propio.
--
-- Cuota: el uso `resumen` tiene su tope por persona (día de Bogotá) y su fondo global (día UTC), que sale de la parte
-- de Nova: Nova queda con presupuesto − reserva del examen − fondo del resumen. Ninguno gasta lo del otro, y la
-- reserva del examen no cambia. Los ajustes, por SQL desde el editor del panel, por ejemplo:
--   update public.ai_settings set summary_user_neurons = 300, summary_neurons = 1000;
--
-- Aviso: el resumen también pasa por un proveedor de inteligencia artificial, así que la persona lo acepta aparte del
-- de Nova y puede retirarlo desde Perfil. Se guardan solo la versión y las fechas; nunca el texto. Se borra con la
-- cuenta. Qué versión hace falta lo decide la función `resumen` (`SUMMARY_CONSENT_VERSION`), no la base.

-- Cuota ----------------------------------------------------------------------------------------------------

alter table public.ai_settings
  add column summary_user_neurons integer not null default 300 check (summary_user_neurons between 0 and 10000000),
  add column summary_neurons integer not null default 1000 check (summary_neurons between 0 and 10000000);

-- Staging tiene 3.000 de presupuesto y 1.000 de reserva: sube a 4.000 para que el fondo del resumen no salga de los
-- 2.000 de Nova. Con cualquier otro ajuste (el inicial es 9.000 y 4.000) no cambia nada.
update public.ai_settings
set budget_neurons = 4000
where budget_neurons = 3000 and (select e.ai_reserve from public.exam_settings e) = 1000;

alter table public.ai_usage drop constraint ai_usage_use_check;
alter table public.ai_usage
  add constraint ai_usage_use_check check (use in ('nova', 'examen', 'calibrar', 'resumen'));

-- `ai_user_remaining` de 20261215 sin contar lo del resumen: son los turnos de Nova.
create or replace function public.ai_user_remaining(p_user uuid) returns integer
  language sql
  stable
  security definer
  set search_path = ''
as $$
  select greatest(0, floor((s.user_neurons - coalesce((
      select sum(case when u.settled_at is null then greatest(u.held, u.used) else u.used end)
      from public.ai_usage u
      where u.user_id = p_user and u.day_bogota = (now() at time zone 'America/Bogota')::date
        and not public.ai_is_exam(u.use) and u.use <> 'resumen'), 0)) / 70.0))::integer
  from public.ai_settings s
$$;

-- `ai_take` de 20261215 con tres fondos que no se prestan: examen, resumen y Nova (el resto). El resumen tiene
-- además su propio tope por persona.
create or replace function public.ai_take(p_user uuid, p_use text, p_neurons integer) returns jsonb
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
  v_summary boolean := p_use = 'resumen';
  v_rest integer;
  v_limit integer;
  v_spent bigint;
  v_id uuid;
begin
  if p_user is null or p_use is null or p_neurons is null or p_neurons < 0 then
    raise exception 'aparte inválido' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('ai_usage', 0));
  select * into v_s from public.ai_settings;
  v_rest := greatest(v_s.budget_neurons - v_reserve, 0);
  v_limit := case
    when v_exam then v_reserve
    when v_summary then least(v_s.summary_neurons, v_rest)
    else greatest(v_rest - v_s.summary_neurons, 0)
  end;

  if not v_exam then
    select coalesce(sum(case when u.settled_at is null then greatest(u.held, u.used) else u.used end), 0)
    into v_spent
    from public.ai_usage u
    where u.user_id = p_user and u.day_bogota = v_day_bog and not public.ai_is_exam(u.use)
      and (u.use = 'resumen') = v_summary;
    if v_spent + p_neurons > (case when v_summary then v_s.summary_user_neurons else v_s.user_neurons end) then
      return jsonb_build_object('ok', false, 'reason', 'user');
    end if;
  end if;

  select coalesce(sum(case when u.settled_at is null then greatest(u.held, u.used) else u.used end), 0)
  into v_spent
  from public.ai_usage u
  where u.day_utc = v_day_utc and public.ai_is_exam(u.use) = v_exam and (u.use = 'resumen') = v_summary;
  if v_spent + p_neurons > v_limit then
    return jsonb_build_object('ok', false, 'reason', case when v_exam then 'quota' else 'global' end);
  end if;

  insert into public.ai_usage (user_id, use, day_utc, day_bogota, held)
  values (p_user, p_use, v_day_utc, v_day_bog, p_neurons)
  returning id into v_id;

  -- Lo de hace más de un mes ya no sirve (ni para el aviso ni para revisar costos).
  delete from public.ai_usage where day_utc < v_day_utc - 30;

  return jsonb_build_object('ok', true, 'hold_id', v_id, 'remaining', public.ai_user_remaining(p_user));
end;
$$;

-- Aviso ----------------------------------------------------------------------------------------------------

create table public.summary_consents (
  user_id uuid primary key references auth.users (id) on delete cascade,
  version integer not null check (version between 1 and 1000),
  accepted_at timestamptz not null default now(),
  withdrawn_at timestamptz
);

-- Sin acceso directo: solo por las funciones de abajo.
alter table public.summary_consents enable row level security;
revoke all on public.summary_consents from public, anon, authenticated;

-- La versión que esta cuenta tiene aceptada; nula si nunca aceptó o si la retiró. Solo para la función `resumen`.
create function public.summary_consent_of(p_user uuid) returns integer
  language sql
  stable
  security definer
  set search_path = ''
as $$
  select version from public.summary_consents where user_id = p_user and withdrawn_at is null
$$;

revoke all on function public.summary_consent_of(uuid) from public, anon, authenticated;
grant execute on function public.summary_consent_of(uuid) to service_role;

-- Lo mismo para la persona de la sesión, y solo lo suyo.
create function public.my_summary_consent() returns integer
  language sql
  stable
  security definer
  set search_path = ''
as $$
  select version from public.summary_consents where user_id = auth.uid() and withdrawn_at is null
$$;

revoke all on function public.my_summary_consent() from public, anon, authenticated;
grant execute on function public.my_summary_consent() to authenticated;

-- Aceptar la versión que la app mostró. Repetirlo no cambia la fecha, y una app vieja no rebaja una versión más
-- nueva que siga aceptada.
create function public.accept_summary_consent(p_version integer) returns void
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
  insert into public.summary_consents as c (user_id, version) values (uid, p_version)
  on conflict (user_id) do update
    set version = excluded.version, accepted_at = now(), withdrawn_at = null
    where c.withdrawn_at is not null or c.version < excluded.version;
end;
$$;

revoke all on function public.accept_summary_consent(integer) from public, anon, authenticated;
grant execute on function public.accept_summary_consent(integer) to authenticated;

-- Retirarlo. Sin nada aceptado no hace nada.
create function public.withdraw_summary_consent() returns void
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
  update public.summary_consents set withdrawn_at = now() where user_id = uid and withdrawn_at is null;
end;
$$;

revoke all on function public.withdraw_summary_consent() from public, anon, authenticated;
grant execute on function public.withdraw_summary_consent() to authenticated;
