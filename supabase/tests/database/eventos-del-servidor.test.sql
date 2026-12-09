-- Eventos del servidor, validador por temas y época de datos (currículo A1–C2, motor de niveles, historia 2;
-- AD-21, AD-33, AD-34). Se corre con `pnpm db:test`. Antes de cada cambio de rol se limpia la sesión.
begin;
select plan(32);

insert into auth.users (id, instance_id, aud, role, email)
values
  ('00000000-0000-4000-8000-00000000000a', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'a@prueba.test'),
  ('00000000-0000-4000-8000-00000000000b', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'b@prueba.test');

-- Inserta como la app: sin época (null) usa la de la columna, como la app de hoy.
create function public.zz_evento(i uuid, tipo text, origen text default 'app', epoca integer default null)
  returns void
  language plpgsql as $$
begin
  if epoca is null then
    insert into public.progress_events (id, type, payload, occurred_at, content_version, source)
    values (i, tipo, '{}', now(), '1', origen)
    on conflict (id) do nothing;
  else
    insert into public.progress_events (id, type, payload, occurred_at, content_version, source, data_epoch)
    values (i, tipo, '{}', now(), '1', origen, epoca)
    on conflict (id) do nothing;
  end if;
end;
$$;
grant execute on function public.zz_evento(uuid, text, text, integer) to authenticated, service_role;

-- La app sigue igual -----------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-00000000000a', true);

select lives_ok($$ select public.zz_evento('00000000-0000-4000-8000-0000000000e1', 'session_completed@1') $$,
  'un evento normal de la app sin época se guarda');
select is((select status || '/' || data_epoch || '/' || source from public.progress_events
    where id = '00000000-0000-4000-8000-0000000000e1'),
  'accepted/1/app', 'aceptado, con época 1 y origen app');

-- La app no escribe eventos del servidor
select throws_ok($$ select public.zz_evento('00000000-0000-4000-8000-0000000000e2', 'server.level_passed@1') $$,
  '23514', 'este evento solo lo escribe el servidor', 'la app no inserta server.*');
select throws_ok($$ select public.zz_evento('00000000-0000-4000-8000-0000000000e3', 'Server.level_passed@1') $$,
  '23514', 'este evento solo lo escribe el servidor', 'ni cambiando mayúsculas');
select throws_ok($$ select public.zz_evento('00000000-0000-4000-8000-0000000000e4', 'session_completed@1', 'server') $$,
  '23514', 'este evento solo lo escribe el servidor', 'la app no marca un evento con source = server');
select is((select count(*)::int from public.progress_events), 1, 'ninguno de los rechazados se guarda');

-- La app no llama a insert_server_event
select throws_ok(
  $$ select public.insert_server_event('00000000-0000-4000-8000-00000000000a', 'server.level_passed@1', '{"level":"A1"}') $$,
  '42501', null, 'authenticated no puede llamar insert_server_event');

reset role;
select set_config('request.jwt.claim.sub', '', true);
set local role anon;
select throws_ok(
  $$ select public.insert_server_event('00000000-0000-4000-8000-00000000000a', 'server.level_passed@1', '{"level":"A1"}') $$,
  '42501', null, 'anon tampoco');

-- El servidor --------------------------------------------------------------------------------------
reset role;
select set_config('request.jwt.claim.sub', '', true);
set local role service_role;

select lives_ok(
  $$ select public.insert_server_event('00000000-0000-4000-8000-00000000000a', 'server.level_passed@1', '{"level":"A1"}',
       now(), '00000000-0000-4000-8000-0000000000a1') $$,
  'service_role inserta server.level_passed@1 con insert_server_event');
select lives_ok(
  $$ select public.insert_server_event('00000000-0000-4000-8000-00000000000a', 'server.level_passed@1', '{"level":"A1"}',
       now(), '00000000-0000-4000-8000-0000000000a1') $$,
  'reintentar con el mismo id no falla');
select throws_ok(
  $$ select public.insert_server_event('00000000-0000-4000-8000-00000000000b', 'server.level_passed@1', '{"level":"A1"}',
       now(), '00000000-0000-4000-8000-0000000000a1') $$,
  '23505', 'el id ya es de otro evento', 'un id ya usado por otra cuenta falla en vez de perder el evento');
select throws_ok(
  $$ select public.insert_server_event('00000000-0000-4000-8000-00000000000a', 'server.placement_set@1', '{}',
       now(), '00000000-0000-4000-8000-0000000000a1') $$,
  '23505', 'el id ya es de otro evento', 'y uno ya usado por otro tipo también');
select throws_ok(
  $$ select public.insert_server_event('00000000-0000-4000-8000-00000000000a', 'server.level_passed@1', '{}',
       now(), '00000000-0000-4000-8000-0000000000e1') $$,
  '23505', 'el id ya es de otro evento', 'y uno ya usado por un evento de la app');
select throws_ok(
  $$ select public.insert_server_event('00000000-0000-4000-8000-00000000000a', 'session_completed@1', '{}') $$,
  '23514', 'solo se insertan eventos server.*', 'insert_server_event no acepta tipos que no son server.*');
select throws_ok(
  $$ select public.insert_server_event('00000000-0000-4000-8000-00000000000a', 'server.level_passed', '{}') $$,
  '23514', 'solo se insertan eventos server.*', 'ni un server.* sin versión');
select throws_ok($$ select public.zz_evento('00000000-0000-4000-8000-0000000000a2', 'server.level_passed@1') $$,
  '23514', 'este evento solo lo escribe el servidor', 'service_role no inserta server.* directo en la tabla');

reset role;
select is((select count(*)::int from public.progress_events where id = '00000000-0000-4000-8000-0000000000a1'), 1,
  'el reintento no duplica');
select is((select user_id::text || '/' || source || '/' || data_epoch || '/' || status || '/' || content_version
    from public.progress_events where id = '00000000-0000-4000-8000-0000000000a1'),
  '00000000-0000-4000-8000-00000000000a/server/1/accepted/0', 'guardado para la cuenta dada, origen server, época vigente');
select is((select count(*)::int from public.progress_events where id = '00000000-0000-4000-8000-0000000000a2'), 0,
  'el insert directo de service_role no se guardó');

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-00000000000a', true);
select is((select payload ->> 'level' from public.progress_events where type = 'server.level_passed@1'), 'A1',
  'la cuenta lee su evento del servidor');
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-00000000000b', true);
select is((select count(*)::int from public.progress_events), 0, 'otra cuenta no lo ve');

-- Época de datos ---------------------------------------------------------------------------------
reset role;
select set_config('request.jwt.claim.sub', '', true);
update public.data_epoch set epoch = 2;

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-00000000000a', true);
select throws_ok($$ select public.zz_evento('00000000-0000-4000-8000-0000000000c1', 'session_completed@1', 'app', 1) $$,
  'PT409', 'el evento es de una época de datos anterior', 'con época global 2 un evento de época 1 falla con PT409');
select throws_ok($$ select public.zz_evento('00000000-0000-4000-8000-0000000000c2', 'session_completed@1') $$,
  'PT409', 'el evento es de una época de datos anterior', 'y uno sin época también (cuenta como 1)');
select throws_ok($$ select public.zz_evento('00000000-0000-4000-8000-0000000000c3', 'legacy_imported@1') $$,
  'PT409', null, 'también la importación heredada');
-- La época va antes que los límites: con la base «llena», un evento viejo recibe PT409 y no PT429.
select set_config('linguapop.max_events_bytes', '1', true);
select throws_ok($$ select public.zz_evento('00000000-0000-4000-8000-0000000000c4', 'session_completed@1') $$,
  'PT409', null, 'la época se valida antes que el freno global');
select set_config('linguapop.max_events_bytes', '', true);
select lives_ok($$ select public.zz_evento('00000000-0000-4000-8000-0000000000c5', 'session_completed@1', 'app', 2) $$,
  'un evento de la época vigente se guarda');
select lives_ok($$ select public.zz_evento('00000000-0000-4000-8000-0000000000e1', 'session_completed@1', 'app', 1) $$,
  'reenviar un id ya guardado de una época vieja se ignora sin fallar');
select is((select string_agg(id::text || ':' || data_epoch, ',' order by id) from public.progress_events
    where type = 'session_completed@1'),
  '00000000-0000-4000-8000-0000000000c5:2,00000000-0000-4000-8000-0000000000e1:1',
  'solo se guardó el de la época vigente y el reenvío no duplica');

reset role;
select set_config('request.jwt.claim.sub', '', true);
set local role service_role;
select lives_ok(
  $$ select public.insert_server_event('00000000-0000-4000-8000-00000000000a', 'server.level_passed@1', '{"level":"A2"}',
       now(), '00000000-0000-4000-8000-0000000000a3') $$,
  'el servidor inserta con la época global 2');
reset role;
select is((select data_epoch from public.progress_events where id = '00000000-0000-4000-8000-0000000000a3'), 2,
  'y el evento lleva la época vigente');

-- Época futura
update public.data_epoch set epoch = 1;
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-00000000000a', true);
select throws_ok($$ select public.zz_evento('00000000-0000-4000-8000-0000000000d1', 'session_completed@1', 'app', 2) $$,
  '23514', 'el evento es de una época de datos que no existe', 'con época global 1 un evento de época 2 se rechaza');

-- La época global no la lee ningún cliente
select throws_ok($$ select epoch from public.data_epoch $$, '42501', null, 'la app no lee la época global');

select * from finish();
rollback;
