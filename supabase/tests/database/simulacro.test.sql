-- Simulacro del examen (épica examen de nivel, historia 8; AD-38, AD-40, AD-41, AD-46). Se corre con `pnpm db:test`.
-- En la transacción `now()` no avanza: otro día se simula cambiando `day`.
begin;
select plan(71);

delete from public.exam_attempts;
delete from public.exam_item_keys;
delete from public.exam_items;
delete from public.exam_calibration;
delete from public.ai_usage;
-- Una lectura y una escritura: slots 1 y 2.
update public.exam_settings set read_count = 1, listen_count = 0, write_count = 1, speak_count = 0,
  ai_reserve = 4000, ai_hold_neurons = 250;

insert into auth.users (id, instance_id, aud, role, email)
select ('00000000-0000-4000-8000-00000000000' || x)::uuid, '00000000-0000-0000-0000-000000000000', 'authenticated',
  'authenticated', x || '@prueba.test'
from unnest(array['a', 'b', 'c', 'd', 'e', 'f']) x;
insert into public.feature_flag_accounts (key, user_id)
select 'curriculo_nuevo', ('00000000-0000-4000-8000-00000000000' || x)::uuid
from unnest(array['a', 'b', 'c', 'd', 'e', 'f']) x;

-- Tres preguntas de cada tipo por modo en A1.
insert into public.exam_items (item_key, version, level, skill, kind, prompt, options)
select k || '-read-' || n, 1, 'A1', 'read', k, jsonb_build_object('question', k || ' lee ' || n),
  '[{"id": "a", "text": "sí"}, {"id": "b", "text": "no"}]'::jsonb
from unnest(array['examen', 'simulacro']) k, generate_series(1, 3) n;
insert into public.exam_items (item_key, version, level, skill, kind, prompt)
select k || '-write-' || n, 1, 'A1', 'write', k, jsonb_build_object('question', k || ' escribe ' || n)
from unnest(array['examen', 'simulacro']) k, generate_series(1, 3) n;
insert into public.exam_item_keys (item_id, correct_option) select id, 'a' from public.exam_items where skill = 'read';

create function pg_temp.u(x text) returns uuid language sql as $$
  select ('00000000-0000-4000-8000-00000000000' || x)::uuid
$$;
create function pg_temp.g() returns jsonb language sql as $$
  select '{"write": {"model": "m", "version": "v"}, "speak": {"model": "m", "version": "v"}}'::jsonb
$$;
create function pg_temp.empezar(x text, p_mode text default 'simulacro') returns jsonb language sql as $$
  select public.exam_start(pg_temp.u(x), p_mode, pg_temp.g())
$$;
create function pg_temp.estado(x text, p_mode text default 'simulacro') returns jsonb language sql as $$
  select public.exam_status(pg_temp.u(x), p_mode, pg_temp.g())
$$;
-- El intento sin terminar de una persona en un modo.
create function pg_temp.i(x text, p_mode text default 'simulacro') returns uuid language sql as $$
  select id from public.exam_attempts
  where user_id = pg_temp.u(x) and mode = p_mode and status not in ('calificado', 'anulado')
$$;
-- Envía el intento en curso y lo califica: aprobado o no (la regla 75/60 la aplica la función `examen`).
create function pg_temp.terminar(x text, p_passed boolean, p_mode text default 'simulacro') returns jsonb
  language plpgsql as $$
declare
  v_id uuid := pg_temp.i(x, p_mode);
  v_lease uuid;
  v_n integer := case when p_passed then 90 else 40 end;
begin
  update public.exam_attempts set section = 'write' where id = v_id;
  perform public.exam_submit(pg_temp.u(x), v_id);
  v_lease := (public.exam_claim(v_id) ->> 'lease')::uuid;
  perform public.exam_grade_answer(v_id, 2, v_n, '{}', null, v_lease);
  return public.exam_finalize(v_id,
    jsonb_build_object('read', v_n, 'write', v_n, 'listen', null, 'speak', null, 'total', v_n), p_passed, v_lease);
end;
$$;
create function pg_temp.eventos(x text) returns text language sql as $$
  select string_agg(type, ',' order by type) from public.progress_events where user_id = pg_temp.u(x)
$$;
create function pg_temp.manana() returns jsonb language sql as $$
  select jsonb_build_object('error', 'attempt_used', 'reopens_at', public.exam_reopens_at(public.exam_today()))
$$;
create function pg_temp.sin_simulacro() returns jsonb language sql as $$
  select '{"error": "not_eligible", "detalle": "sin_simulacro"}'::jsonb
$$;
-- Aparte de otra persona en el fondo del examen, para dejar gastadas `p_n` neuronas en total.
create function pg_temp.gastado(p_n integer) returns void language plpgsql as $$
begin
  delete from public.ai_usage;
  insert into public.ai_usage (user_id, use, day_utc, day_bogota, held, used, settled_at)
  values (pg_temp.u('f'), 'examen', (now() at time zone 'utc')::date, public.exam_today(), 250, p_n, now());
end;
$$;

-- Permisos ------------------------------------------------------------------------------------------------------

select is((select count(*)::integer from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname in ('exam_mock_passed', 'exam_mock_passed_id', 'exam_mocks_used')
      and has_function_privilege('service_role', p.oid, 'execute')
      and not has_function_privilege('anon', p.oid, 'execute')
      and not has_function_privilege('authenticated', p.oid, 'execute')), 3,
  'las funciones nuevas solo las ejecuta service_role');
select is((select mocks_per_day from public.exam_settings), 2, 'dos simulacros por día');

-- Sin calibrar o sin banco: cerrados los dos, y esos motivos mandan sobre el simulacro que falta ---------------------

select is(pg_temp.empezar('a'), '{"error": "not_eligible", "detalle": "not_calibrated"}'::jsonb,
  'sin calibrar no hay simulacro');
select is(pg_temp.empezar('a', 'examen'), '{"error": "not_eligible", "detalle": "not_calibrated"}'::jsonb,
  'ni examen: la calibración se dice antes que el simulacro que falta');
insert into public.exam_calibration (run_id, level, skill, model, prompt_version, slot, item_key, answer, marks,
  reference_score, ai_score, closed_at)
select '00000000-0000-4000-8000-0000000000f1', 'A1', 'write', 'm', 'v', n, 'x', 'texto', 's t n s s', 85, 80, now()
from generate_series(1, 10) n;
select is(pg_temp.empezar('a', 'otro'), '{"error": "invalid"}'::jsonb, 'un modo que no existe se rechaza');
select is(pg_temp.empezar('a', null), '{"error": "invalid"}'::jsonb, 'sin modo, también');

-- Sin simulacro aprobado -----------------------------------------------------------------------------------------

select is(pg_temp.empezar('a', 'examen'), pg_temp.sin_simulacro(), 'sin simulacro aprobado el examen no empieza');
select is(pg_temp.estado('a', 'examen') - 'sections' - 'pending' - 'appeals' - 'appeals_ready', jsonb_build_object('level', 'A1', 'can_start', false,
    'blocked', 'not_eligible', 'detalle', 'sin_simulacro', 'reopens_at', null, 'attempt', null, 'result', null,
    'annulled', null, 'mocks', '{"used": 0, "limit": 2, "passed": false}'::jsonb), 'estado del examen lo dice');
select is(pg_temp.estado('a') -> 'can_start', 'true'::jsonb, 'el simulacro sí se puede empezar');
select is((select count(*)::integer from public.exam_attempts), 0, 'nada quedó guardado');

-- Primer simulacro, reprobado ------------------------------------------------------------------------------------

select ok(pg_temp.empezar('a') ? 'attempt_id', 'A empieza un simulacro');
select is((select mode || '/' || section from public.exam_attempts where id = pg_temp.i('a')), 'simulacro/read',
  'con su modo y la primera sección abierta');
select is((select array_agg(distinct i.kind) from public.exam_answers an join public.exam_items i on i.id = an.item_id
    where an.attempt_id = pg_temp.i('a')), array['simulacro'], 'el sorteo solo saca preguntas del simulacro');
select is((select u.held from public.ai_usage u join public.exam_attempts a on a.ai_hold_id = u.id
    where a.id = pg_temp.i('a')), 250, 'aparta lo mismo que un examen');
select is(pg_temp.empezar('a'), '{"error": "attempt_open"}'::jsonb, 'con uno en curso no empieza otro');
select is(pg_temp.estado('a') -> 'mocks', '{"used": 1, "limit": 2, "passed": false}'::jsonb, 'cuenta desde que empieza');
select is(pg_temp.estado('a', 'examen') -> 'attempt', 'null'::jsonb, 'y no aparece en el estado del examen');
select is(pg_temp.terminar('a', false), '{"ok": true, "events": true}'::jsonb, 'lo reprueba');
select is(pg_temp.eventos('a'), 'server.exam_attempt@1', 'reprobado: solo el evento del intento');
select is((select payload ->> 'modo' from public.progress_events where user_id = pg_temp.u('a')), 'simulacro',
  'con su modo');
select is(pg_temp.estado('a') -> 'result' -> 'passed', 'false'::jsonb, 'estado trae las notas');
select is(pg_temp.estado('a', 'examen') -> 'result', 'null'::jsonb, 'solo en su modo');
select is(pg_temp.empezar('a', 'examen'), pg_temp.sin_simulacro(), 'el examen sigue cerrado');

-- Segundo, aprobado: abre el examen el mismo día -------------------------------------------------------------------

select ok(pg_temp.empezar('a') ? 'attempt_id', 'empieza el segundo');
select set_config('test.a2', pg_temp.i('a')::text, true);
select is(pg_temp.terminar('a', true), '{"ok": true, "events": true}'::jsonb, 'lo aprueba');
select is(pg_temp.eventos('a'), 'server.exam_attempt@1,server.exam_attempt@1,server.mock_passed@1',
  'aprobado: mock_passed, nunca level_passed');
select is((select id from public.progress_events where user_id = pg_temp.u('a') and type = 'server.mock_passed@1'),
  public.exam_mock_passed_id(current_setting('test.a2')::uuid), 'con el id v5 del intento');
select is((select payload from public.progress_events where user_id = pg_temp.u('a') and type = 'server.mock_passed@1'),
  jsonb_build_object('attempt_id', current_setting('test.a2'), 'level', 'A1'), 'con intento y nivel');
select is(public.exam_mock_passed_id('00000000-0000-4000-8000-0000000000c1'),
  extensions.uuid_generate_v5('6f1c9a52-3d7e-4b8a-9e21-5c0d4f7a8b13',
    '00000000-0000-4000-8000-0000000000c1:server.mock_passed@1'), 'el id v5 es fijo por intento');
select is(public.exam_current_level(pg_temp.u('a')), 'A1', 'TU NIVEL no cambia');
select is(pg_temp.estado('a') -> 'mocks', '{"used": 2, "limit": 2, "passed": true}'::jsonb, 'estado: aprobado y los dos usados');
select is(pg_temp.empezar('a'), pg_temp.manana(), 'el tercero del día se niega con la hora en que reabre');
select is(pg_temp.estado('a') ->> 'blocked', 'attempt_used', 'y estado lo dice');
select is(pg_temp.estado('a', 'examen') -> 'can_start', 'true'::jsonb, 'el examen queda abierto el mismo día');
select ok(pg_temp.empezar('a', 'examen') ? 'attempt_id', 'y empieza');
select is((select array_agg(distinct i.kind) from public.exam_answers an join public.exam_items i on i.id = an.item_id
    where an.attempt_id = pg_temp.i('a', 'examen')), array['examen'], 'el sorteo del examen solo saca las suyas');
select is(pg_temp.terminar('a', false, 'examen') ->> 'ok', 'true', 'reprueba el examen');
select is(pg_temp.empezar('a', 'examen'), pg_temp.manana(), 'el día del examen queda gastado, con su hora');

-- Otro día: uno aprobado basta ------------------------------------------------------------------------------------

update public.exam_attempts set day = day - 1, graded_at = graded_at - interval '1 day' where user_id = pg_temp.u('a');
select is(pg_temp.estado('a', 'examen') -> 'can_start', 'true'::jsonb, 'otro día y tras reprobar, sigue abierto');
select is(pg_temp.estado('a') -> 'mocks' -> 'used', '0'::jsonb, 'los de ayer no cuentan');
select ok(pg_temp.empezar('a') ? 'attempt_id', 'con uno aprobado se pueden hacer más');
select pg_temp.terminar('a', false);
select is(pg_temp.estado('a', 'examen') -> 'can_start', 'true'::jsonb, 'aprobado y luego reprobado: el examen sigue abierto');
-- Un simulacro de otro nivel no abre este, pero cuenta en el límite del día.
update public.exam_attempts set level = 'A2' where user_id = pg_temp.u('a') and day = public.exam_today();
select is(pg_temp.estado('a') -> 'mocks' -> 'used', '1'::jsonb, 'el límite es de la persona, no del nivel');
select ok(not public.exam_mock_passed(pg_temp.u('a'), 'A2'), 'aprobado A1 no vale para A2');

-- El examen ya abierto sin simulacro (al desplegar) sigue --------------------------------------------------------------

insert into public.exam_attempts (user_id, mode, level, settings, day, data_epoch, grader, section, section_started_at)
values (pg_temp.u('b'), 'examen', 'A1', public.exam_settings_json(), public.exam_today(),
  (select epoch from public.data_epoch), pg_temp.g(), 'read', now());
insert into public.exam_answers (attempt_id, slot, skill, item_id, item_version, option_order)
select pg_temp.i('b', 'examen'), case i.skill when 'read' then 1 else 2 end, i.skill, i.id, 1,
  case i.skill when 'read' then '["a", "b"]'::jsonb end
from public.exam_items i where i.item_key in ('examen-read-1', 'examen-write-1');
select is(pg_temp.estado('b', 'examen') -> 'attempt' ->> 'status', 'abierto', 'el intento abierto antes se retoma');
select is(pg_temp.terminar('b', true, 'examen'), '{"ok": true, "events": true}'::jsonb, 'y se califica normal');
select is(public.exam_current_level(pg_temp.u('b')), 'A2', 'y da el nivel');

-- Simulacro de ayer sin terminar y anulado ------------------------------------------------------------------------

select pg_temp.empezar('c');
update public.exam_attempts set day = day - 1 where user_id = pg_temp.u('c');
select is(pg_temp.estado('c') -> 'attempt' ->> 'status', 'vencido', 'el de ayer vence');
select is(pg_temp.estado('c') -> 'mocks' -> 'used', '0'::jsonb, 'y cuenta en su día');
select is(pg_temp.empezar('c'), '{"error": "attempt_open"}'::jsonb, 'sin calificar no deja empezar otro');
update public.exam_attempts set status = 'anulado', day = public.exam_today() where user_id = pg_temp.u('c');
select is(pg_temp.estado('c') -> 'mocks' -> 'used', '0'::jsonb, 'un anulado de hoy no cuenta en el límite');
select is(pg_temp.estado('c') -> 'annulled' ->> 'level', 'A1', 'y estado lo informa');
select is(pg_temp.estado('c') -> 'can_start', 'true'::jsonb, 'se puede repetir');

-- Pendientes: primero los del modo que se pide ----------------------------------------------------------------------

insert into public.exam_attempts (id, user_id, mode, level, status, settings, day, data_epoch, started_at)
values
  ('00000000-0000-4000-8000-0000000000d1', pg_temp.u('d'), 'examen', 'A1', 'enviado', public.exam_settings_json(),
    public.exam_today(), 1, now() - interval '2 hours'),
  ('00000000-0000-4000-8000-0000000000d2', pg_temp.u('d'), 'simulacro', 'A1', 'enviado', public.exam_settings_json(),
    public.exam_today(), 1, now() - interval '1 hour');
select is(pg_temp.estado('d') -> 'pending',
  '["00000000-0000-4000-8000-0000000000d2", "00000000-0000-4000-8000-0000000000d1"]'::jsonb,
  'pidiendo el simulacro va primero, aunque sea más nuevo');
select is(pg_temp.estado('d', 'examen') -> 'pending',
  '["00000000-0000-4000-8000-0000000000d1", "00000000-0000-4000-8000-0000000000d2"]'::jsonb, 'pidiendo el examen, el examen');
delete from public.exam_attempts where user_id = pg_temp.u('d');

-- Reinicio y época ---------------------------------------------------------------------------------------------------

select pg_temp.empezar('d');
update public.profiles set progress_reset_at = now() where id = pg_temp.u('d');
select is(pg_temp.terminar('d', true), '{"ok": true, "events": false}'::jsonb, 'reinicio durante el simulacro: sin eventos');
select is(pg_temp.estado('d') -> 'result' -> 'passed', 'true'::jsonb, 'sale aprobado');
select is(pg_temp.estado('d') -> 'mocks', '{"used": 1, "limit": 2, "passed": false}'::jsonb,
  'pero no abre el examen, y el usado sigue contando');
select is(pg_temp.empezar('d', 'examen'), pg_temp.sin_simulacro(), 'el examen pide otro');
select public.insert_server_event(pg_temp.u('d'), 'server.mock_passed@1',
  '{"attempt_id": "00000000-0000-4000-8000-0000000000c1", "level": "A1"}', now() + interval '1 second');
select ok(public.exam_mock_passed(pg_temp.u('d'), 'A1'), 'uno posterior al reinicio vale');
update public.profiles set progress_reset_at = now() + interval '1 second' where id = pg_temp.u('d');
select ok(not public.exam_mock_passed(pg_temp.u('d'), 'A1'), 'con otro reinicio, ese deja de valer');

-- Reserva de IA ----------------------------------------------------------------------------------------------------

select pg_temp.gastado(3501);
select is(pg_temp.empezar('e'), '{"error": "quota"}'::jsonb, 'si dejaría menos de 250, el simulacro no empieza');
select is(pg_temp.estado('e') -> 'mocks' -> 'used', '0'::jsonb, 'ni cuenta');
select is((select count(*)::integer from public.ai_usage), 1, 'ni aparta');
select pg_temp.gastado(3500);
select ok(pg_temp.empezar('e') ? 'attempt_id', 'si deja justo 250, empieza');
select public.insert_server_event(pg_temp.u('f'), 'server.mock_passed@1',
  '{"attempt_id": "00000000-0000-4000-8000-0000000000c2", "level": "A1"}');
select ok(pg_temp.empezar('f', 'examen') ? 'attempt_id', 'y esos 250 los puede usar un examen');
select ok(strpos(pg_get_functiondef('public.exam_start(uuid, text, jsonb)'::regprocedure), 'p_user::text, 0')
    < strpos(pg_get_functiondef('public.exam_start(uuid, text, jsonb)'::regprocedure), $re$hashtextextended('ai_usage', 0)$re$),
  'candados en orden: persona y luego ai_usage');

-- Validador --------------------------------------------------------------------------------------------------------

select throws_ok($$ select public.insert_server_event(pg_temp.u('a'), 'server.mock_passed@1', '{"level": "A1"}') $$,
  '23514', null, 'mock_passed sin intento no vale');
select throws_ok($$ select public.insert_server_event(pg_temp.u('a'), 'server.mock_passed@1',
  '{"attempt_id": "00000000-0000-4000-8000-0000000000c1", "level": "a1"}') $$, '23514', null, 'ni con un nivel que no existe');

-- Banco ------------------------------------------------------------------------------------------------------------

delete from public.exam_attempts;
delete from public.exam_items where kind = 'simulacro' and skill = 'write';
select is(pg_temp.empezar('e'), '{"error": "not_eligible", "detalle": "sin_banco"}'::jsonb, 'sin banco no hay simulacro');
update public.data_epoch set epoch = epoch + 1;
select ok(not public.exam_mock_passed(pg_temp.u('a'), 'A1'), 'en una época nueva el aprobado de antes no cuenta');

select * from finish();
rollback;
