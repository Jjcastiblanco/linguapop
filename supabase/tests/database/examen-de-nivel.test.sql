-- Examen de nivel, tracer de lectura (épica examen de nivel, historia 2; AD-38..AD-42, AD-47). Se corre con
-- `pnpm db:test`. Antes de cada cambio de rol se limpia la sesión. En la transacción `now()` no avanza.
begin;
select plan(79);

-- Banco e intentos propios de la prueba: lo cargado a mano en la base local no cuenta (se revierte al final).
delete from public.exam_attempts;
delete from public.exam_item_keys;
delete from public.exam_items;
-- Esta prueba es la del tracer de lectura: sin escritura ni escucha (las pruebas escritura-con-ia y escucha las
-- cubren).
update public.exam_settings set write_count = 0, listen_count = 0, speak_count = 0;

insert into auth.users (id, instance_id, aud, role, email)
values
  ('00000000-0000-4000-8000-00000000000a', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'a@prueba.test'),
  ('00000000-0000-4000-8000-00000000000b', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'b@prueba.test'),
  ('00000000-0000-4000-8000-00000000000c', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'c@prueba.test'),
  ('00000000-0000-4000-8000-00000000000d', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'd@prueba.test'),
  ('00000000-0000-4000-8000-0000000000ee', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'p@prueba.test');

-- El interruptor, para todas menos B; P es publicadora.
insert into public.feature_flag_accounts (key, user_id)
select 'curriculo_nuevo', u from unnest(array[
  '00000000-0000-4000-8000-00000000000a', '00000000-0000-4000-8000-00000000000c',
  '00000000-0000-4000-8000-00000000000d', '00000000-0000-4000-8000-0000000000ee']::uuid[]) u;
update public.profiles set role = 'publisher' where id = '00000000-0000-4000-8000-0000000000ee';

-- Banco de `n` preguntas de lectura A1 (clave siempre «b»), con un sufijo para cambiar el contenido.
create function pg_temp.banco(n integer, kind text default 'examen', sufijo text default '') returns jsonb
  language sql as $$
  select jsonb_build_object('items', jsonb_agg(jsonb_build_object(
    'id', 'p-' || kind || '-' || i, 'version', 1, 'level', 'A1', 'skill', 'read', 'kind', kind,
    'passage', 'Texto ' || i || sufijo, 'question', 'Pregunta ' || i || '?',
    'options', jsonb_build_array(jsonb_build_object('id', 'a', 'text', 'no ' || i),
      jsonb_build_object('id', 'b', 'text', 'sí ' || i), jsonb_build_object('id', 'c', 'text', 'tal vez ' || i),
      jsonb_build_object('id', 'd', 'text', 'nunca ' || i)),
    'answer', 'b')))
  from generate_series(1, n) i
$$;

create function pg_temp.items_del_intento(p_attempt uuid) returns text[]
  language sql as $$
  select array_agg(i.item_key order by i.item_key)
  from public.exam_answers a join public.exam_items i on i.id = a.item_id where a.attempt_id = p_attempt
$$;

-- Permisos ------------------------------------------------------------------------------------------------

select is((select array_agg(p.proname::text order by p.proname) from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and (p.proname like 'exam\_%' or p.proname = 'feature_enabled_for')
      and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))),
  array['exam_load_bank'], 'de las funciones exam_% y feature_enabled_for, solo exam_load_bank la ejecuta una sesión');
select ok(not has_function_privilege('anon', 'public.exam_load_bank(jsonb)', 'execute'),
  'anon no ejecuta exam_load_bank');
select is((select count(*)::integer from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and (p.proname like 'exam\_%' or p.proname = 'feature_enabled_for')
      and p.proname not in ('exam_load_bank', 'exam_appeal_resolve', 'exam_appeals_waiting')
      and not has_function_privilege('service_role', p.oid, 'execute')),
  0, 'service_role ejecuta las demás, menos las dos de apelaciones que solo corre postgres');
select is((select count(*)::integer from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind = 'r' and c.relname like 'exam\_%' and c.relrowsecurity), 8,
  'las ocho tablas del examen (con exam_calibration, exam_voice_cleanup y exam_appeals) tienen RLS');
select is((select count(*)::integer from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind = 'r' and c.relname like 'exam\_%'
      and (has_table_privilege('anon', c.oid, 'select') or has_table_privilege('authenticated', c.oid, 'select')
        or has_table_privilege('authenticated', c.oid, 'insert'))), 0,
  'ningún cliente lee ni escribe las tablas del examen');

-- Interruptor por persona -------------------------------------------------------------------------------

select ok(public.feature_enabled_for('curriculo_nuevo', '00000000-0000-4000-8000-00000000000a'), 'A tiene el interruptor');
select ok(not public.feature_enabled_for('curriculo_nuevo', '00000000-0000-4000-8000-00000000000b'), 'B no');

-- Carga del banco ---------------------------------------------------------------------------------------

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-00000000000a', true);
select throws_ok($$ select public.exam_load_bank(pg_temp.banco(24)) $$, '42501', null,
  'una estudiante no carga el banco');
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-0000000000ee', true);
select throws_like($$ select public.exam_load_bank(pg_temp.banco(23)) $$, '%banco corto: A1 examen read tiene 23%',
  'con menos de 3 × 8 preguntas de lectura revierte');
reset role;
select is((select count(*)::integer from public.exam_items), 0, 'y no deja nada');

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-0000000000ee', true);
select is(public.exam_load_bank(pg_temp.banco(24)) -> 'nuevas', '24'::jsonb, 'con 24 carga las 24');
select is(public.exam_load_bank(pg_temp.banco(24)) -> 'sin_cambios', '24'::jsonb,
  'cargar lo mismo otra vez no inserta nada');
select throws_ok($$ select public.exam_load_bank(pg_temp.banco(24, 'examen', ' cambiado')) $$, '23505', null,
  'otro contenido con la misma versión revierte');
select throws_like($$ select public.exam_load_bank(jsonb_build_object('items', jsonb_build_array(
    pg_temp.banco(1) -> 'items' -> 0 || '{"id": "s-1", "kind": "simulacro"}'::jsonb))) $$,
  '%a la vez en examen y en simulacro%', 'una pregunta del examen en el simulacro revierte');
reset role;
select is((select count(*)::integer from public.exam_items), 24, 'tras los rechazos siguen las 24');
select is((select count(*)::integer from public.exam_item_keys), 24, 'cada una con su clave aparte');
select set_config('request.jwt.claim.sub', '', true);

-- Sin interruptor -----------------------------------------------------------------------------------------

select is(public.exam_start('00000000-0000-4000-8000-00000000000b'), '{"error": "flag_off"}'::jsonb,
  'sin interruptor no empieza');
select is((select count(*)::integer from public.exam_attempts), 0, 'ni guarda nada');

-- Empezar --------------------------------------------------------------------------------------------------

-- Simulacro aprobado (historia 8): sin él, el examen no se empieza. `p_cuando` para que quede después de un reinicio.
create function pg_temp.simulacro(p_user uuid, p_cuando timestamptz default now()) returns uuid language sql as $$
  select public.insert_server_event(p_user, 'server.mock_passed@1',
    jsonb_build_object('attempt_id', gen_random_uuid(), 'level', 'A1'), p_cuando)
$$;
select pg_temp.simulacro(u) from unnest(array['00000000-0000-4000-8000-00000000000a', '00000000-0000-4000-8000-00000000000c', '00000000-0000-4000-8000-00000000000d']::uuid[]) u;

select is(public.exam_status('00000000-0000-4000-8000-00000000000a') -> 'can_start', 'true'::jsonb,
  'A puede empezar A1');
select set_config('test.i1', public.exam_start('00000000-0000-4000-8000-00000000000a') ->> 'attempt_id', true);
select isnt(current_setting('test.i1'), null, 'A empieza un intento');
select is((select level || '/' || status || '/' || mode from public.exam_attempts where id = current_setting('test.i1')::uuid),
  'A1/abierto/examen', 'de A1, abierto, en modo examen');
select is((select count(*)::integer from public.exam_answers where attempt_id = current_setting('test.i1')::uuid
    and jsonb_array_length(option_order) = 4), 8, 'con 8 preguntas fijadas y 4 opciones cada una');
select is((select settings -> 'read' ->> 'count' from public.exam_attempts where id = current_setting('test.i1')::uuid),
  '8', 'copia los ajustes al empezar');
select is(public.exam_start('00000000-0000-4000-8000-00000000000a'), '{"error": "attempt_open"}'::jsonb,
  'un segundo empezar da attempt_open');
select ok(pg_get_functiondef('public.exam_start(uuid, text, jsonb)'::regprocedure)
    ~ 'pg_advisory_xact_lock\(hashtextextended\(p_user::text, 0\)\)',
  'empezar toma el candado de la persona');
select throws_ok($$ insert into public.exam_attempts (user_id, mode, level, settings, day, data_epoch)
    values ('00000000-0000-4000-8000-00000000000a', 'examen', 'A1', '{}', current_date, 1) $$, '23505', null,
  'el índice único no deja dos intentos no finales');

-- Lo que ve la persona: sin clave, sin ids de opciones ni de preguntas.
select is(jsonb_array_length(public.exam_status('00000000-0000-4000-8000-00000000000a') -> 'attempt' -> 'questions'), 8,
  'estado trae las 8 preguntas');
select ok(public.exam_status('00000000-0000-4000-8000-00000000000a')::text !~ '(correct|item_key|item_id|option_order|"id": "[abcd]"|p-examen)',
  'sin clave ni ids de pregunta u opción');
select is(jsonb_typeof(public.exam_status('00000000-0000-4000-8000-00000000000a') -> 'attempt' -> 'questions' -> 0 -> 'options' -> 0),
  'string', 'las opciones son solo textos');

-- Responder --------------------------------------------------------------------------------------------------

select is(public.exam_answer('00000000-0000-4000-8000-00000000000a', current_setting('test.i1')::uuid, 1, 4),
  '{"error": "invalid"}'::jsonb, 'una opción fuera de rango no vale');
select is(public.exam_answer('00000000-0000-4000-8000-00000000000b', current_setting('test.i1')::uuid, 1, 0),
  '{"error": "invalid", "detalle": "cerrado"}'::jsonb, 'otra persona no responde el intento');
-- A responde bien las 6 primeras (la posición de «b» en el orden barajado) y mal las 2 últimas.
select public.exam_answer('00000000-0000-4000-8000-00000000000a', current_setting('test.i1')::uuid, a.slot,
  (select (o.n - 1)::integer from jsonb_array_elements_text(a.option_order) with ordinality o(id, n)
    where (o.id = 'b') = (a.slot <= 6) order by o.n limit 1))
from public.exam_answers a where a.attempt_id = current_setting('test.i1')::uuid;
select is((select count(*)::integer from public.exam_answers where attempt_id = current_setting('test.i1')::uuid and answer = 'b'),
  6, 'guarda el id de la opción elegida, no la posición');
select is(public.exam_status('00000000-0000-4000-8000-00000000000a') -> 'attempt' -> 'questions' -> 0 -> 'answer',
  (select to_jsonb((o.n - 1)::integer) from public.exam_answers a,
    jsonb_array_elements_text(a.option_order) with ordinality o(id, n)
    where a.attempt_id = current_setting('test.i1')::uuid and a.slot = 1 and o.id = 'b'),
  'estado devuelve la posición elegida');

-- Enviar, arriendo y finalizar ----------------------------------------------------------------------------

select is(public.exam_submit('00000000-0000-4000-8000-00000000000a', current_setting('test.i1')::uuid),
  '{"status": "enviado"}'::jsonb, 'enviar pasa a enviado');
select is(public.exam_submit('00000000-0000-4000-8000-00000000000a', current_setting('test.i1')::uuid),
  '{"status": "enviado"}'::jsonb, 'enviar dos veces no cambia nada');
select is(public.exam_status('00000000-0000-4000-8000-00000000000a') -> 'pending',
  jsonb_build_array(current_setting('test.i1')), 'estado lo lista para calificar');
select set_config('test.l1', public.exam_claim(current_setting('test.i1')::uuid) ->> 'lease', true);
select isnt(current_setting('test.l1'), null, 'toma el arriendo');
select is((select sum(score)::integer from public.exam_answers where attempt_id = current_setting('test.i1')::uuid),
  600, 'califica cada respuesta por clave: 6 de 8');
select is(public.exam_claim(current_setting('test.i1')::uuid), '{"error": "not_claimable"}'::jsonb,
  'con el arriendo vigente nadie más lo toma');
-- Arriendo vencido: otro lo retoma y el primero ya no puede finalizar.
update public.exam_attempts set lease_until = now() - interval '1 second' where id = current_setting('test.i1')::uuid;
select is(public.exam_status('00000000-0000-4000-8000-00000000000a') -> 'pending',
  jsonb_build_array(current_setting('test.i1')), 'con el arriendo vencido vuelve a estar pendiente');
select set_config('test.l2', public.exam_claim(current_setting('test.i1')::uuid) ->> 'lease', true);
select isnt(current_setting('test.l2'), current_setting('test.l1'), 'se retoma con otro arriendo');
select is(public.exam_finalize(current_setting('test.i1')::uuid, '{"read": 75, "write": null, "listen": null, "speak": null, "total": 75}',
    true, current_setting('test.l1')::uuid), '{"error": "lease"}'::jsonb, 'el arriendo viejo no finaliza');
select is(public.exam_finalize(current_setting('test.i1')::uuid, '{"read": 75, "write": null, "listen": null, "speak": null, "total": 75}',
    true, current_setting('test.l2')::uuid), '{"ok": true, "events": true}'::jsonb, 'el vigente sí, con eventos');
select is(public.exam_finalize(current_setting('test.i1')::uuid, '{"read": 75, "write": null, "listen": null, "speak": null, "total": 75}',
    true, current_setting('test.l2')::uuid), '{"error": "lease"}'::jsonb, 'finalizar dos veces no hace nada');
select is((select count(*)::integer from public.progress_events where user_id = '00000000-0000-4000-8000-00000000000a'
    and type <> 'server.mock_passed@1'), 2, 'un exam_attempt y un level_passed, una sola vez');
select is((select id from public.progress_events where type = 'server.level_passed@1'
    and user_id = '00000000-0000-4000-8000-00000000000a'),
  'e36c1c73-9f3d-500f-820f-d5149e7d3a23'::uuid, 'level_passed con id v5 fijo de cuenta y nivel');
select is((select payload from public.progress_events where type = 'server.level_passed@1'
    and user_id = '00000000-0000-4000-8000-00000000000a'),
  jsonb_build_object('level', 'A1', 'attempt_id', current_setting('test.i1')), 'con nivel e intento');
select is((select id from public.progress_events where type = 'server.exam_attempt@1'
    and user_id = '00000000-0000-4000-8000-00000000000a'),
  public.exam_attempt_event_id(current_setting('test.i1')::uuid, 1), 'exam_attempt con id v5 del intento');
select is(public.exam_attempt_event_id('00000000-0000-4000-8000-0000000000c1', 1),
  '5ac932de-1755-56af-97f0-3c390f0b0a3f'::uuid, 'el id v5 de exam_attempt es fijo');
select is((select id from public.progress_events where type = 'server.level_passed@1'
    and user_id = '00000000-0000-4000-8000-00000000000a'),
  'e36c1c73-9f3d-500f-820f-d5149e7d3a23'::uuid, 'en la época 1 el id de level_passed es el de siempre');
select is(public.exam_current_level('00000000-0000-4000-8000-00000000000a'), 'A2', 'TU NIVEL pasa a A2');

-- Día gastado y sin banco --------------------------------------------------------------------------------

select is(public.exam_start('00000000-0000-4000-8000-00000000000a'),
  jsonb_build_object('error', 'attempt_used', 'reopens_at', public.exam_reopens_at(public.exam_today())),
  'el mismo día da attempt_used con la hora de reapertura');
select is(public.exam_status('00000000-0000-4000-8000-00000000000a') -> 'result' -> 'passed', 'true'::jsonb,
  'estado trae el resultado de hoy');
update public.exam_attempts set day = day - 1 where id = current_setting('test.i1')::uuid;
select is(public.exam_start('00000000-0000-4000-8000-00000000000a'),
  '{"error": "not_eligible", "detalle": "sin_banco"}'::jsonb, 'otro día, en A2 sin banco: sin_banco');
select is((select count(*)::integer from public.exam_attempts where user_id = '00000000-0000-4000-8000-00000000000a'),
  1, 'y no guarda otro intento');

-- Sorteo sin repetir y recarga ----------------------------------------------------------------------------

-- C ve 8 preguntas; su segundo intento (otro día) trae 8 que no vio.
select set_config('test.c1', public.exam_start('00000000-0000-4000-8000-00000000000c') ->> 'attempt_id', true);
select public.exam_submit('00000000-0000-4000-8000-00000000000c', current_setting('test.c1')::uuid);
select public.exam_finalize(current_setting('test.c1')::uuid, '{"read": 0, "write": null, "listen": null, "speak": null, "total": 0}',
  false, (public.exam_claim(current_setting('test.c1')::uuid) ->> 'lease')::uuid);
update public.exam_attempts set day = day - 1 where id = current_setting('test.c1')::uuid;
select set_config('test.c2', public.exam_start('00000000-0000-4000-8000-00000000000c') ->> 'attempt_id', true);
select is((select count(*)::integer from unnest(pg_temp.items_del_intento(current_setting('test.c2')::uuid)) k
    where k = any(pg_temp.items_del_intento(current_setting('test.c1')::uuid))), 0,
  'el segundo sorteo evita lo ya visto');
select set_config('test.c2items', pg_temp.items_del_intento(current_setting('test.c2')::uuid)::text, true);
-- Una versión nueva de todas las preguntas no toca el intento en curso.
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-0000000000ee', true);
select is(public.exam_load_bank(jsonb_build_object('items', (select jsonb_agg(e || '{"version": 2}'::jsonb)
    from jsonb_array_elements(pg_temp.banco(24, 'examen', ' v2') -> 'items') e))) -> 'nuevas', '24'::jsonb,
  'la versión 2 se carga');
reset role;
select set_config('request.jwt.claim.sub', '', true);
select is((select count(*)::integer from public.exam_answers a join public.exam_items i on i.id = a.item_id
    where a.attempt_id = current_setting('test.c2')::uuid and i.version = 1 and a.item_version = 1), 8,
  'el intento en curso sigue con la versión 1');
select ok(public.exam_status('00000000-0000-4000-8000-00000000000c')::text !~ ' v2',
  'y muestra el texto de la versión 1');

-- Vencido: abierto de un día anterior ----------------------------------------------------------------------

update public.exam_attempts set day = day - 1 where id = current_setting('test.c2')::uuid;
select is(public.exam_status('00000000-0000-4000-8000-00000000000c') -> 'attempt' ->> 'status', 'vencido',
  'un abierto de ayer pasa a vencido con cualquier operación');
select is(public.exam_answer('00000000-0000-4000-8000-00000000000c', current_setting('test.c2')::uuid, 1, 0),
  '{"error": "invalid", "detalle": "cerrado"}'::jsonb, 'y ya no se responde');
select isnt(public.exam_claim(current_setting('test.c2')::uuid) ->> 'lease', null, 'se califica con lo respondido');

-- Eventos omitidos tras un reinicio, un PT409 o una época nueva ----------------------------------------------

select set_config('test.d1', public.exam_start('00000000-0000-4000-8000-00000000000d') ->> 'attempt_id', true);
select public.exam_submit('00000000-0000-4000-8000-00000000000d', current_setting('test.d1')::uuid);
update public.profiles set progress_reset_at = now() where id = '00000000-0000-4000-8000-00000000000d';
select is(public.exam_finalize(current_setting('test.d1')::uuid, '{"read": 100, "write": null, "listen": null, "speak": null, "total": 100}',
    true, (public.exam_claim(current_setting('test.d1')::uuid) ->> 'lease')::uuid),
  '{"ok": true, "events": false}'::jsonb, 'empezado antes del reinicio: calificado sin eventos');
select is((select count(*)::integer from public.progress_events where user_id = '00000000-0000-4000-8000-00000000000d'
    and type <> 'server.mock_passed@1'), 0,
  'ningún evento');
-- Empezado después del reinicio, pero el reinicio quedó en el futuro: el evento da PT409.
update public.exam_attempts set day = day - 1 where id = current_setting('test.d1')::uuid;
select is(public.exam_status('00000000-0000-4000-8000-00000000000d') -> 'detalle', '"sin_simulacro"'::jsonb,
  'el simulacro de antes del reinicio ya no vale');
select pg_temp.simulacro('00000000-0000-4000-8000-00000000000d', now() + interval '1 second');
select is(public.exam_status('00000000-0000-4000-8000-00000000000d') -> 'result' ->> 'attempt_id', current_setting('test.d1'),
  'empezado ayer y calificado hoy: estado trae su resultado');
select is(public.exam_status('00000000-0000-4000-8000-00000000000d') -> 'can_start', 'true'::jsonb,
  'pero no gasta el día de hoy');
update public.profiles set progress_reset_at = now() + interval '1 hour' where id = '00000000-0000-4000-8000-00000000000d';
select pg_temp.simulacro('00000000-0000-4000-8000-00000000000d', now() + interval '2 hours');
select set_config('test.d2', public.exam_start('00000000-0000-4000-8000-00000000000d') ->> 'attempt_id', true);
update public.exam_attempts set started_at = now() + interval '2 hours' where id = current_setting('test.d2')::uuid;
select public.exam_submit('00000000-0000-4000-8000-00000000000d', current_setting('test.d2')::uuid);
select is(public.exam_finalize(current_setting('test.d2')::uuid, '{"read": 100, "write": null, "listen": null, "speak": null, "total": 100}',
    true, (public.exam_claim(current_setting('test.d2')::uuid) ->> 'lease')::uuid),
  '{"ok": true, "events": false}'::jsonb, 'un PT409 al escribir deja el intento calificado sin eventos');
select is((select status from public.exam_attempts where id = current_setting('test.d2')::uuid), 'calificado',
  'calificado');

-- Validador ----------------------------------------------------------------------------------------------

select lives_ok($$ select public.insert_server_event('00000000-0000-4000-8000-00000000000b', 'server.level_passed@1',
    '{"level": "A1"}') $$, 'level_passed sin attempt_id (guion de la épica 1) vale');
select throws_ok($$ select public.insert_server_event('00000000-0000-4000-8000-00000000000b', 'server.level_passed@1',
    '{"level": "A1", "attempt_id": "x"}') $$, '23514', null, 'con un attempt_id que no es UUID no');
select throws_ok($$ select public.insert_server_event('00000000-0000-4000-8000-00000000000b', 'server.exam_attempt@1',
    '{"attempt_id": "00000000-0000-4000-8000-0000000000c1", "level": "A1", "modo": "examen", "revision": 1,
      "scores": {"read": 101, "write": null, "listen": null, "speak": null, "total": 75}, "passed": true}') $$,
  '23514', null, 'exam_attempt con una nota fuera de 0–100 no');

-- Época nueva ----------------------------------------------------------------------------------------------

update public.data_epoch set epoch = 2;
select is(public.exam_current_level('00000000-0000-4000-8000-00000000000a'), 'A1',
  'en una época nueva los niveles de la anterior no cuentan');
select is(public.exam_finalize(current_setting('test.c2')::uuid, '{"read": 100, "write": null, "listen": null, "speak": null, "total": 100}',
    true, (select lease_token from public.exam_attempts where id = current_setting('test.c2')::uuid)),
  '{"ok": true, "events": false}'::jsonb, 'un intento de la época anterior se califica sin eventos');
select isnt(public.exam_level_passed_id('00000000-0000-4000-8000-00000000000a', 'A1'), 'e36c1c73-9f3d-500f-820f-d5149e7d3a23'::uuid,
  'en la época 2 el id de level_passed es otro');
select lives_ok($$ select public.insert_server_event('00000000-0000-4000-8000-00000000000a', 'server.level_passed@1',
    '{"level": "A1"}', now() + interval '1 second',
    public.exam_level_passed_id('00000000-0000-4000-8000-00000000000a', 'A1')) from generate_series(1, 2) $$,
  'aprobar otra vez A1 en la época 2, y repetirlo');
select is((select array_agg(e.data_epoch order by e.data_epoch) from public.progress_events e
    where e.user_id = '00000000-0000-4000-8000-00000000000a' and e.type = 'server.level_passed@1' and e.payload ->> 'level' = 'A1'),
  array[1, 2], 'queda un evento por época');
select is(public.exam_current_level('00000000-0000-4000-8000-00000000000a'), 'A2', 'y TU NIVEL vuelve a subir');

-- Borrar la cuenta --------------------------------------------------------------------------------------

delete from auth.users where id = '00000000-0000-4000-8000-00000000000c';
select is((select count(*)::integer from public.exam_attempts where user_id = '00000000-0000-4000-8000-00000000000c'), 0,
  'borrar la cuenta borra sus intentos y respuestas');

select * from finish();
rollback;
