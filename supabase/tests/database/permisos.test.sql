-- Permisos por fila del esquema inicial (épica 5, historia 5.1). Se corre con `pnpm db:test`.
begin;
select plan(31);

-- Dos estudiantes (el disparador crea sus perfiles) y un snapshot publicado y otro borrador.
insert into auth.users (id, instance_id, aud, role, email)
values
  ('00000000-0000-4000-8000-00000000000a', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'a@prueba.test'),
  ('00000000-0000-4000-8000-00000000000b', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'b@prueba.test');

-- La migración de la semilla ya publicó el snapshot 1; la prueba parte de contenido vacío (todo se deshace al terminar).
delete from public.content_latest;
delete from public.content_snapshots;

insert into public.content_snapshots (id, schema_version, version, content, status, published_at)
values
  ('00000000-0000-4000-8000-0000000000c1', 1, 1, '{"units": []}', 'published', now()),
  ('00000000-0000-4000-8000-0000000000c2', 1, 2, '{"units": []}', 'draft', null);
insert into public.content_latest (schema_version, snapshot_id)
values (1, '00000000-0000-4000-8000-0000000000c1');

select is((select count(*)::int from public.profiles), 2, 'cada cuenta nueva tiene su perfil');
select is((select role::text from public.profiles where id = '00000000-0000-4000-8000-00000000000a'),
  'student', 'el perfil nace con el rol de estudiante');

-- Estudiante A -------------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-00000000000a', true);

insert into public.progress_events (id, user_id, type, payload, occurred_at, content_version)
values ('00000000-0000-4000-8000-0000000000e1', '00000000-0000-4000-8000-00000000000b',
  'session_completed@1', '{"xp": 10, "user_id": "00000000-0000-4000-8000-00000000000b"}', now(), '1');

select is((select user_id::text from public.progress_events where id = '00000000-0000-4000-8000-0000000000e1'),
  '00000000-0000-4000-8000-00000000000a', 'el usuario del evento sale de la sesión, no de lo enviado');
select is((select payload ? 'user_id' from public.progress_events where id = '00000000-0000-4000-8000-0000000000e1'),
  false, 'el user_id del payload se descarta');
select is((select payload ->> 'xp' from public.progress_events where id = '00000000-0000-4000-8000-0000000000e1'),
  '10', 'el resto del payload se conserva');

insert into public.progress_events (id, user_id, type, payload, occurred_at, content_version)
values ('00000000-0000-4000-8000-0000000000e1', '00000000-0000-4000-8000-00000000000a',
  'session_completed@1', '{"xp": 999}', now(), '1')
on conflict (id) do nothing;
select is((select count(*)::int from public.progress_events), 1, 'reenviar el mismo id no duplica el evento');
select is((select payload ->> 'xp' from public.progress_events), '10', 'el reenvío no pisa el evento guardado');

select throws_ok(
  $$ update public.progress_events set payload = '{}' $$, '42501', null,
  'un cliente no puede actualizar eventos');
select throws_ok(
  $$ delete from public.progress_events $$, '42501', null,
  'un cliente no puede borrar eventos');
select throws_ok(
  $$ update public.profiles set role = 'publisher' $$, '42501', null,
  'un estudiante no puede cambiar su propio rol');
select lives_ok(
  $$ update public.profiles set display_name = 'Ana' $$,
  'un estudiante sí puede cambiar su nombre visible');

-- Estudiante B -------------------------------------------------------------------------------
select throws_ok(
  $$ select * from public.ai_usage $$, '42501', null,
  'un estudiante no lee el uso de IA (historia 4 del examen)');
select throws_ok(
  $$ select public.ai_hold('00000000-0000-4000-8000-00000000000a', 'nova', '{}') $$, '42501', null,
  'ni aparta neuronas por su cuenta');

select throws_ok(
  $$ select * from public.exam_calibration $$, '42501', null,
  'un estudiante no lee la calibración del examen (historia 5)');
select throws_ok(
  $$ select public.exam_grade_answer(gen_random_uuid(), 1, 100, '{}', null, gen_random_uuid()) $$, '42501', null,
  'ni se pone nota en la escritura');
select throws_ok(
  $$ select public.exam_calibration_close('00000000-0000-4000-8000-00000000000a', gen_random_uuid()) $$, '42501', null,
  'ni cierra una calibración');
select throws_ok(
  $$ select public.exam_voice_take('00000000-0000-4000-8000-00000000000a', gen_random_uuid(), 1) $$, '42501', null,
  'ni pide una ruta para su voz por su cuenta (historia 6)');
select throws_ok(
  $$ select public.exam_voice_expired() $$, '42501', null, 'ni corre la limpieza de la voz');
select throws_ok(
  $$ select * from public.exam_voice_cleanup $$, '42501', null, 'ni lee la dirección de la limpieza');
select throws_ok(
  $$ select * from public.exam_appeals $$, '42501', null, 'ni lee las apelaciones (historia 10)');
select throws_ok(
  $$ select public.exam_appeal_resolve(gen_random_uuid(), array['17 s t n s s'], 'x') $$, '42501', null,
  'ni resuelve la suya');
select throws_ok(
  $$ select public.exam_appeal_apply(gen_random_uuid(), '{}', '{"total": 100}', true) $$, '42501', null,
  'ni se cambia la nota');

select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-00000000000b', true);

select is((select count(*)::int from public.progress_events), 0, 'B no ve los eventos de A');
select is((select count(*)::int from public.profiles), 1, 'B solo ve su propio perfil');

insert into public.progress_events (id, user_id, type, payload, occurred_at, content_version)
values ('00000000-0000-4000-8000-0000000000e1', '00000000-0000-4000-8000-00000000000b',
  'session_completed@1', '{"xp": 1}', now(), '1')
on conflict (id) do nothing;
select is((select count(*)::int from public.progress_events), 0, 'B no puede tomar el id de un evento de A');

select is((select count(*)::int from public.content_snapshots), 1, 'B lee solo los snapshots publicados');

select throws_ok(
  $$ insert into public.content_snapshots (schema_version, version, content) values (1, 3, '{}') $$,
  '42501', null, 'un estudiante no escribe contenido');

-- Sin sesión ---------------------------------------------------------------------------------
reset role;
set local role anon;
select set_config('request.jwt.claim.sub', '', true);

select is((select count(*)::int from public.content_latest), 1, 'sin sesión se lee el puntero latest publicado');
select throws_ok(
  $$ insert into public.progress_events (id, type, payload, occurred_at, content_version)
     values ('00000000-0000-4000-8000-0000000000e9', 'x@1', '{}', now(), '1') $$,
  '42501', null, 'sin sesión no se escriben eventos');
select throws_ok(
  $$ select * from public.ai_settings $$, '42501', null, 'sin sesión no se leen los ajustes de IA');
select throws_ok(
  $$ select public.ai_settle('00000000-0000-4000-8000-00000000000a', gen_random_uuid(), '{}') $$, '42501', null,
  'ni se ajustan apartes');

select * from finish();
rollback;
