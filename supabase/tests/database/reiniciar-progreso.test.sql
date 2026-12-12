-- Borrar todo el progreso de una cuenta (ticket 1). Se corre con `pnpm db:test`. Antes de cada cambio de rol
-- se limpia la sesión. En la transacción `now()` no avanza: lo de «después» del reinicio va con `now() + 1 s`.
begin;
select plan(20);

select set_config('test.week', (date_trunc('week', now() at time zone 'utc'))::date::text, true);

insert into auth.users (id, instance_id, aud, role, email)
values
  ('00000000-0000-4000-8000-00000000000a', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'a@prueba.test'),
  ('00000000-0000-4000-8000-00000000000b', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'b@prueba.test');

-- Inserta como la app una lección con `xp`, ocurrida `desfase` respecto a `now()`.
create function public.zz_leccion(i uuid, xp integer, desfase interval) returns void
  language sql as $$
  insert into public.progress_events (id, type, payload, occurred_at, content_version)
  values (i, 'session_completed@1', jsonb_build_object('xp', xp), now() + desfase, '1')
  on conflict (id) do nothing
$$;
grant execute on function public.zz_leccion(uuid, integer, interval) to authenticated;

create function public.zz_xp(u uuid) returns integer language sql security definer as $$
  select weekly_xp from public.league_members
  where user_id = u and week_start = current_setting('test.week')::date
$$;

-- Cada cuenta abre la liga y hace una lección -----------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-00000000000a', true);
select public.open_league();
select public.zz_leccion('00000000-0000-4000-8000-0000000000e1', 20, interval '-1 minute');
-- Con el reloj del cliente adelantado: ocurrida medio segundo después de `now()`.
select public.zz_leccion('00000000-0000-4000-8000-0000000000e6', 5, interval '500 milliseconds');
reset role;
select set_config('request.jwt.claim.sub', '', true);
-- A también aprobó un nivel (evento del servidor).
select public.insert_server_event('00000000-0000-4000-8000-00000000000a', 'server.level_passed@1', '{"level":"A1"}',
  now() - interval '1 minute', '00000000-0000-4000-8000-0000000000f1');

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-00000000000b', true);
select public.open_league();
select public.zz_leccion('00000000-0000-4000-8000-0000000000e2', 30, interval '-1 minute');
reset role;
select set_config('request.jwt.claim.sub', '', true);

select is(public.zz_xp('00000000-0000-4000-8000-00000000000a'), 25, 'antes: A tiene 25 XP de liga');

-- Sin sesión no se puede -----------------------------------------------------------------------
set local role anon;
select throws_ok($$ select public.reset_my_progress() $$, '42501', null, 'anon no puede ejecutarla');
reset role;

set local role authenticated;
select set_config('request.jwt.claim.sub', '', true);
select throws_ok($$ select public.reset_my_progress() $$, '28000', null, 'con una sesión vacía tampoco');

-- A reinicia su progreso -----------------------------------------------------------------------
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-00000000000a', true);
select lives_ok($$ select public.reset_my_progress() $$, 'A reinicia su progreso');
select throws_ok($$ update public.profiles set progress_reset_at = null $$, '42501', null,
  'A no puede cambiar la marca del reinicio');
reset role;
select set_config('request.jwt.claim.sub', '', true);

select is((select count(*)::int from public.progress_events where user_id = '00000000-0000-4000-8000-00000000000a'), 0,
  'no quedan eventos de A, tampoco los del servidor');
select is(public.zz_xp('00000000-0000-4000-8000-00000000000a'), 0, 'el XP de liga de A en esta semana es 0');
select is((select progress_reset_at from public.profiles where id = '00000000-0000-4000-8000-00000000000a'),
  now() + interval '500 milliseconds',
  'el perfil de A anota el reinicio: la hora del evento borrado más tardío, posterior a now()');
select is((select count(*)::int from auth.users where id = '00000000-0000-4000-8000-00000000000a'), 1,
  'la cuenta de A sigue existiendo');

-- B sigue intacta --------------------------------------------------------------------------------
select is((select count(*)::int from public.progress_events where user_id = '00000000-0000-4000-8000-00000000000b'), 1,
  'los eventos de B siguen');
select is(public.zz_xp('00000000-0000-4000-8000-00000000000b'), 30, 'el XP de liga de B sigue');
select is((select progress_reset_at from public.profiles where id = '00000000-0000-4000-8000-00000000000b'), null,
  'el perfil de B no tiene marca de reinicio');

-- Otra pestaña de A reenvía lo borrado --------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-00000000000a', true);
select throws_ok($$ select public.zz_leccion('00000000-0000-4000-8000-0000000000e1', 20, interval '-1 minute') $$,
  'PT409', 'el evento es anterior al reinicio del progreso', 'reenviar un evento borrado falla con PT409');
select throws_ok($$ select public.zz_leccion('00000000-0000-4000-8000-0000000000e3', 20, interval '0') $$,
  'PT409', 'el evento es anterior al reinicio del progreso', 'también uno del mismo instante del reinicio');
select throws_ok($$ select public.zz_leccion('00000000-0000-4000-8000-0000000000e6', 5, interval '500 milliseconds') $$,
  'PT409', 'el evento es anterior al reinicio del progreso',
  'reenviar un evento borrado con hora futura (reloj adelantado) también falla con PT409');

-- Lo hecho después cuenta
select lives_ok($$ select public.zz_leccion('00000000-0000-4000-8000-0000000000e4', 15, interval '1 second') $$,
  'una lección hecha después del reinicio se guarda');
reset role;
select set_config('request.jwt.claim.sub', '', true);
select is((select status from public.progress_events where id = '00000000-0000-4000-8000-0000000000e4'), 'accepted',
  'y queda aceptada');
select is(public.zz_xp('00000000-0000-4000-8000-00000000000a'), 15, 'y suma a la liga');

-- El servidor tampoco devuelve un nivel aprobado antes del reinicio
select throws_ok($$ select public.insert_server_event('00000000-0000-4000-8000-00000000000a', 'server.level_passed@1',
    '{"level":"A1"}', now() - interval '1 minute', '00000000-0000-4000-8000-0000000000f1') $$,
  'PT409', null, 'un evento del servidor anterior al reinicio falla con PT409');

-- B, sin reinicio, sigue guardando eventos con cualquier hora
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-00000000000b', true);
select lives_ok($$ select public.zz_leccion('00000000-0000-4000-8000-0000000000e5', 10, interval '-1 hour') $$,
  'B no se ve afectada por el reinicio de A');
reset role;

select * from finish();
rollback;
