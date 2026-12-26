-- Escritura calificada por IA con calibración (épica examen de nivel, historia 5; AD-42, AD-43, AD-45, AD-50).
-- Se corre con `pnpm db:test`. En la transacción `now()` no avanza: los plazos se mueven con update.
begin;
select plan(79);

delete from public.exam_attempts;
delete from public.exam_item_keys;
delete from public.exam_items;
delete from public.exam_calibration;
delete from public.ai_usage;
-- Sin escucha ni habla: las cubren las pruebas escucha y habla.
update public.exam_settings set listen_count = 0, speak_count = 0;

insert into auth.users (id, instance_id, aud, role, email)
values
  ('00000000-0000-4000-8000-00000000000a', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'a@prueba.test'),
  ('00000000-0000-4000-8000-00000000000b', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'b@prueba.test'),
  ('00000000-0000-4000-8000-0000000000ee', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'p@prueba.test');
insert into public.feature_flag_accounts (key, user_id)
select 'curriculo_nuevo', u from unnest(array[
  '00000000-0000-4000-8000-00000000000a', '00000000-0000-4000-8000-00000000000b']::uuid[]) u;
update public.profiles set role = 'publisher' where id = '00000000-0000-4000-8000-0000000000ee';

-- Banco A1 del examen: `n_read` lecturas (clave «a») y `n_write` tareas de escritura.
create function pg_temp.banco(n_read integer, n_write integer) returns jsonb
  language sql as $$
  select jsonb_build_object('items',
    coalesce((select jsonb_agg(jsonb_build_object(
      'id', 'r-' || i, 'version', 1, 'level', 'A1', 'skill', 'read', 'kind', 'examen', 'question', 'Lectura ' || i,
      'options', jsonb_build_array(jsonb_build_object('id', 'a', 'text', 'sí'), jsonb_build_object('id', 'b', 'text', 'no')),
      'answer', 'a')) from generate_series(1, n_read) i), '[]'::jsonb)
    || coalesce((select jsonb_agg(jsonb_build_object(
      'id', 'w-' || i, 'version', 1, 'level', 'A1', 'skill', 'write', 'kind', 'examen',
      'question', 'Escribe sobre el tema ' || i)) from generate_series(1, n_write) i), '[]'::jsonb))
$$;

-- Una corrida de calibración de 10 respuestas (referencia 85) con `k` en banda (IA 80) y el resto fuera (IA 10).
create function pg_temp.corrida(p_run uuid, k integer, p_model text default 'm', p_version text default 'v1')
  returns jsonb
  language sql as $$
  select jsonb_agg(public.exam_calibration_record('00000000-0000-4000-8000-0000000000ee', p_run, 'A1', 'write',
    p_model, p_version, n, 'w-1', 'Respuesta ' || n, 's t n s s', 85, case when n <= k then 80 else 10 end, '{}'))
  from generate_series(1, 10) n
$$;

create function pg_temp.g(p_model text default 'm', p_version text default 'v1') returns jsonb
  language sql as $$
  select jsonb_build_object('write', jsonb_build_object('model', p_model, 'version', p_version))
$$;

-- Deja un intento en la sección `p_skill`, recién empezada (el paso a paso lo prueba plazo-por-seccion).
create function pg_temp.ir(p_attempt uuid, p_skill text) returns void language sql as $$
  update public.exam_attempts set section = p_skill, section_started_at = now(), section_closed_at = null
  where id = p_attempt
$$;

-- Ajustes y permisos -----------------------------------------------------------------------------------------

select is((select write_count || '/' || review_percent from public.exam_settings), '2/20',
  'el examen pide 2 tareas de escritura y marca el 20 % para revisión');
select is((select array_agg(p.proname::text order by p.proname) from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname in ('exam_is_publisher', 'exam_calibrated', 'exam_ai_tasks',
      'exam_calibration_record', 'exam_calibration_close', 'exam_answer_text', 'exam_grade_answer', 'exam_release',
      'exam_mark_pending_ai', 'exam_ai_room', 'exam_status', 'exam_start', 'exam_eligibility', 'exam_claim',
      'exam_questions')
      and has_function_privilege('service_role', p.oid, 'execute')
      and not has_function_privilege('anon', p.oid, 'execute')
      and not has_function_privilege('authenticated', p.oid, 'execute')),
  array['exam_ai_room', 'exam_ai_tasks', 'exam_answer_text', 'exam_calibrated', 'exam_calibration_close',
    'exam_calibration_record', 'exam_claim', 'exam_eligibility', 'exam_grade_answer', 'exam_is_publisher',
    'exam_mark_pending_ai', 'exam_questions', 'exam_release', 'exam_start', 'exam_status'],
  'las funciones nuevas y recreadas solo las ejecuta service_role');
select ok(not has_table_privilege('authenticated', 'public.exam_calibration', 'select')
    and not has_table_privilege('anon', 'public.exam_calibration', 'select'),
  'ningún cliente lee la calibración');
select ok(public.exam_is_publisher('00000000-0000-4000-8000-0000000000ee')
    and not public.exam_is_publisher('00000000-0000-4000-8000-00000000000a')
    and not public.exam_is_publisher(gen_random_uuid()),
  'exam_is_publisher lee el rol por id, sin sesión');

-- Carga del banco con escritura ------------------------------------------------------------------------------

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-0000000000ee', true);
select throws_like($$ select public.exam_load_bank(pg_temp.banco(24, 5)) $$,
  '%banco corto: A1 examen write tiene 5%', 'con menos de 3 × 2 tareas de escritura revierte');
select throws_like($$ select public.exam_load_bank(jsonb_build_object('items', jsonb_build_array(
    pg_temp.banco(0, 1) -> 'items' -> 0 || '{"options": [{"id": "a", "text": "a"}], "answer": "a"}'::jsonb))) $$,
  '%no lleva opciones ni clave%', 'una tarea de escritura con opciones o clave revierte');
select is(public.exam_load_bank(pg_temp.banco(24, 6)) -> 'nuevas', '30'::jsonb,
  'carga 24 lecturas y 6 tareas de escritura sin opciones ni clave');
select is(public.exam_load_bank(pg_temp.banco(24, 6)) -> 'sin_cambios', '30'::jsonb,
  'cargar lo mismo otra vez no cambia nada');
reset role;
select set_config('request.jwt.claim.sub', '', true);
select is((select count(*)::integer from public.exam_items i where i.skill = 'write' and i.options is null
    and not exists (select 1 from public.exam_item_keys k where k.item_id = i.id)), 6,
  'las tareas quedan sin opciones y sin clave');
select is(jsonb_array_length(public.exam_ai_tasks('A1', 'write')), 6, 'exam_ai_tasks lista las 6 tareas vigentes');

-- Calibración --------------------------------------------------------------------------------------------

select is(public.exam_status('00000000-0000-4000-8000-00000000000a', 'examen', pg_temp.g()) -> 'detalle',
  '"not_calibrated"'::jsonb, 'sin calibración vigente, el nivel queda cerrado (not_calibrated)');
select is(public.exam_start('00000000-0000-4000-8000-00000000000a', 'examen', pg_temp.g()),
  '{"error": "not_eligible", "detalle": "not_calibrated"}'::jsonb, 'y empezar da not_eligible con detalle');
select is(public.exam_calibration_record('00000000-0000-4000-8000-00000000000a', gen_random_uuid(), 'A1', 'write',
    'm', 'v1', 1, 'w-1', 'x', 's t n s s', 85, 80, '{}'), '{"error": "forbidden"}'::jsonb,
  'una estudiante no guarda calibración');
select pg_temp.corrida('00000000-0000-4000-8000-0000000000f1', 8);
select is(public.exam_calibration_close('00000000-0000-4000-8000-00000000000a', '00000000-0000-4000-8000-0000000000f1'),
  '{"error": "forbidden"}'::jsonb, 'ni la cierra');
-- Una corrida de 9 no se puede cerrar.
select pg_temp.corrida('00000000-0000-4000-8000-0000000000f9', 10) ;
delete from public.exam_calibration where run_id = '00000000-0000-4000-8000-0000000000f9' and slot = 10;
select is(public.exam_calibration_close('00000000-0000-4000-8000-0000000000ee', '00000000-0000-4000-8000-0000000000f9') ->> 'error',
  'invalid', 'una corrida con menos de 10 respuestas no se cierra');
select ok(not public.exam_calibrated('A1', 'write', 'm', 'v1'), 'una corrida abierta no calibra');
select is(public.exam_calibration_close('00000000-0000-4000-8000-0000000000ee', '00000000-0000-4000-8000-0000000000f1')
    - 'model' - 'version',
  '{"level": "A1", "skill": "write", "matches": 8, "total": 10, "calibrated": true, "vigente": true}'::jsonb,
  '8 de 10 en banda: calibrada');
select ok(public.exam_calibrated('A1', 'write', 'm', 'v1'), 'la combinación queda calibrada');
select ok(not public.exam_calibrated('A1', 'write', 'otro', 'v1'), 'otro modelo no');
select ok(not public.exam_calibrated('A1', 'write', 'm', 'v2'), 'otra versión del prompt no');
select ok(not public.exam_calibrated('A2', 'write', 'm', 'v1'), 'otro nivel no');
select is(public.exam_calibration_record('00000000-0000-4000-8000-0000000000ee', '00000000-0000-4000-8000-0000000000f1', 'A1',
    'write', 'm', 'v1', 1, 'w-1', 'x', 's t n s s', 85, 10, '{}') ->> 'error', 'invalid',
  'una corrida cerrada no se cambia');
select is(public.exam_calibration_record('00000000-0000-4000-8000-0000000000ee', '00000000-0000-4000-8000-0000000000f9', 'A1',
    'write', 'otro', 'v1', 10, 'w-1', 'x', 's t n s s', 85, 80, '{}') ->> 'error', 'invalid',
  'una corrida no mezcla combinaciones');
-- La última corrida cerrada manda: una de 7 de 10 deja la combinación sin calibrar.
select pg_temp.corrida('00000000-0000-4000-8000-0000000000f2', 7);
select is(public.exam_calibration_close('00000000-0000-4000-8000-0000000000ee', '00000000-0000-4000-8000-0000000000f2') -> 'calibrated',
  'false'::jsonb, '7 de 10: no calibrada');
select ok(not public.exam_calibrated('A1', 'write', 'm', 'v1'), 'y deja de estar vigente la corrida anterior');
select is(public.exam_calibration_close('00000000-0000-4000-8000-0000000000ee', '00000000-0000-4000-8000-0000000000f2') -> 'matches',
  '7'::jsonb, 'cerrar otra vez devuelve lo mismo');
select pg_temp.corrida('00000000-0000-4000-8000-0000000000f3', 10);
select public.exam_calibration_close('00000000-0000-4000-8000-0000000000ee', '00000000-0000-4000-8000-0000000000f3');
select ok(public.exam_calibrated('A1', 'write', 'm', 'v1'), 'una corrida nueva de 10 de 10 la vuelve a calibrar');

-- Empezar con escritura --------------------------------------------------------------------------------------

-- Simulacro aprobado (historia 8): sin él, el examen no se empieza. `p_cuando` para que quede después de un reinicio.
create function pg_temp.simulacro(p_user uuid, p_cuando timestamptz default now()) returns uuid language sql as $$
  select public.insert_server_event(p_user, 'server.mock_passed@1',
    jsonb_build_object('attempt_id', gen_random_uuid(), 'level', 'A1'), p_cuando)
$$;
select pg_temp.simulacro(u) from unnest(array['00000000-0000-4000-8000-00000000000a', '00000000-0000-4000-8000-00000000000b']::uuid[]) u;

select is(public.exam_status('00000000-0000-4000-8000-00000000000a', 'examen', null) -> 'detalle', '"not_calibrated"'::jsonb,
  'sin combinación (sin proveedor) tampoco se puede empezar');
select set_config('test.i1', public.exam_start('00000000-0000-4000-8000-00000000000a', 'examen', pg_temp.g()) ->> 'attempt_id', true);
select isnt(current_setting('test.i1'), null, 'con la combinación calibrada, A empieza');
select is((select grader from public.exam_attempts where id = current_setting('test.i1')::uuid), pg_temp.g(),
  'el intento guarda el modelo y la versión al empezar');
select is((select count(*)::integer from public.exam_answers where attempt_id = current_setting('test.i1')::uuid
    and skill = 'write' and option_order is null), 2, '2 tareas de escritura, sin opciones');
select is((select array_agg(skill order by slot) from public.exam_answers where attempt_id = current_setting('test.i1')::uuid),
  array['read', 'read', 'read', 'read', 'read', 'read', 'read', 'read', 'write', 'write'], 'lectura primero y escritura después');
select pg_temp.ir(current_setting('test.i1')::uuid, 'write');
select is((public.exam_status('00000000-0000-4000-8000-00000000000a', 'examen', pg_temp.g()) -> 'attempt' -> 'questions' -> 0)
    - 'question',
  '{"slot": 9, "skill": "write", "passage": null, "options": [], "answer": null, "text": null}'::jsonb,
  'estado muestra la tarea sin opciones y sin texto todavía');
select is(public.exam_status('00000000-0000-4000-8000-00000000000a', 'examen', pg_temp.g()) -> 'sections' -> 1,
  '{"skill": "write", "count": 2, "minutes": 25}'::jsonb, 'las secciones incluyen la escritura');

-- Responder la escritura ---------------------------------------------------------------------------------------

select is(public.exam_answer_text('00000000-0000-4000-8000-00000000000a', current_setting('test.i1')::uuid, 9, repeat('x', 1001)),
  '{"error": "invalid"}'::jsonb, 'más de 1.000 caracteres no vale');
select is(public.exam_answer_text('00000000-0000-4000-8000-00000000000a', current_setting('test.i1')::uuid, 1, 'hola'),
  '{"error": "invalid"}'::jsonb, 'texto en un slot de lectura no vale');
select is(public.exam_answer('00000000-0000-4000-8000-00000000000a', current_setting('test.i1')::uuid, 9, 0),
  '{"error": "invalid"}'::jsonb, 'una opción en un slot de escritura no vale');
select is(public.exam_answer_text('00000000-0000-4000-8000-00000000000b', current_setting('test.i1')::uuid, 9, 'hola'),
  '{"error": "invalid", "detalle": "cerrado"}'::jsonb, 'otra persona no escribe en el intento');
select is(public.exam_answer_text('00000000-0000-4000-8000-00000000000a', current_setting('test.i1')::uuid, 9, repeat('é', 1000)),
  '{"ok": true}'::jsonb, '1.000 caracteres (no bytes) valen');
select is(public.exam_answer_text('00000000-0000-4000-8000-00000000000a', current_setting('test.i1')::uuid, 9, 'My family is big.'),
  '{"ok": true}'::jsonb, 'se puede cambiar mientras está abierto');
select is(public.exam_answer_text('00000000-0000-4000-8000-00000000000a', current_setting('test.i1')::uuid, 10, E'  \n '),
  '{"ok": true}'::jsonb, 'solo espacios se acepta');
select is((select answer from public.exam_answers where attempt_id = current_setting('test.i1')::uuid and slot = 10), null,
  'y queda vacía');
select is(public.exam_status('00000000-0000-4000-8000-00000000000a', 'examen', pg_temp.g()) -> 'attempt' -> 'questions' -> 0 ->> 'text',
  'My family is big.', 'estado devuelve el texto guardado');

-- Calificar: arriendo, nota única, liberar, pendiente --------------------------------------------------------

select public.exam_submit('00000000-0000-4000-8000-00000000000a', current_setting('test.i1')::uuid);
select set_config('test.c1', public.exam_claim(current_setting('test.i1')::uuid)::text, true);
select set_config('test.l1', current_setting('test.c1')::jsonb ->> 'lease', true);
select is((select lease_until - now() from public.exam_attempts where id = current_setting('test.i1')::uuid), interval '120 seconds',
  'el arriendo dura 120 s');
select is(current_setting('test.c1')::jsonb -> 'grader', pg_temp.g(), 'el arriendo trae la combinación del intento');
select is((current_setting('test.c1')::jsonb -> 'answers' -> 8) - 'question',
  '{"slot": 9, "skill": "write", "score": null, "text": "My family is big."}'::jsonb,
  'y cada escritura sin nota con su texto');
select is(current_setting('test.c1')::jsonb -> 'answers' -> 8 ->> 'question', 'Escribe sobre el tema ' ||
    (select substr(i.item_key, 3) from public.exam_answers a join public.exam_items i on i.id = a.item_id
      where a.attempt_id = current_setting('test.i1')::uuid and a.slot = 9), 'y su enunciado');
select is(public.exam_finalize(current_setting('test.i1')::uuid, '{"read": 0, "write": 0, "listen": null, "speak": null, "total": 0}',
    false, current_setting('test.l1')::uuid), '{"error": "ungraded"}'::jsonb, 'finalizar con escritura sin nota no se puede');
select is(public.exam_grade_answer(current_setting('test.i1')::uuid, 9, 80, '{"criteria": {}}', '{"input_tokens": 300, "output_tokens": 20}',
    gen_random_uuid()), '{"error": "lease"}'::jsonb, 'sin el arriendo no se pone nota');
select is(public.exam_grade_answer(current_setting('test.i1')::uuid, 9, 80, '{"criteria": {}}', '{"input_tokens": 300, "output_tokens": 20}',
    current_setting('test.l1')::uuid), '{"ok": true}'::jsonb, 'con el arriendo se guarda la nota');
select is(public.exam_grade_answer(current_setting('test.i1')::uuid, 9, 10, '{}', '{"input_tokens": 300}',
    current_setting('test.l1')::uuid), '{"error": "graded"}'::jsonb, 'una sola vez');
select is(public.exam_grade_answer(current_setting('test.i1')::uuid, 1, 10, '{}', null,
    current_setting('test.l1')::uuid), '{"error": "graded"}'::jsonb, 'y solo en escritura o habla');
select is((select score || '/' || (detail ->> 'criteria') from public.exam_answers
    where attempt_id = current_setting('test.i1')::uuid and slot = 9), '80/{}', 'con su detalle');
select is((select u.used from public.exam_attempts a join public.ai_usage u on u.id = a.ai_hold_id
    where a.id = current_setting('test.i1')::uuid), 13, 'cobrada al aparte del intento (13 neuronas)');
select ok(public.exam_ai_room(current_setting('test.i1')::uuid), 'queda cupo en el aparte');
-- Sin tiempo: vuelve a enviado sin perder la nota.
select is(public.exam_release(current_setting('test.i1')::uuid, current_setting('test.l1')::uuid), '{"ok": true}'::jsonb,
  'liberar el arriendo');
select is((select status || '/' || (lease_token is null) from public.exam_attempts where id = current_setting('test.i1')::uuid),
  'enviado/true', 'vuelve a enviado');
select set_config('test.l2', public.exam_claim(current_setting('test.i1')::uuid) ->> 'lease', true);
select is(public.exam_claim(current_setting('test.i1')::uuid), '{"error": "not_claimable"}'::jsonb,
  'con el arriendo tomado nadie más lo toma');
select is((select count(*)::integer from public.exam_answers where attempt_id = current_setting('test.i1')::uuid and score is not null
    and skill = 'write'), 1, 'la nota de la primera escritura se conserva');
-- Falla de la IA: pendiente_ia, con plazo de 5 minutos.
select is(public.exam_mark_pending_ai(current_setting('test.i1')::uuid, current_setting('test.l2')::uuid,
    '{"input_tokens": 300, "output_tokens": 20}'), '{"ok": true}'::jsonb, 'una falla de la IA lo deja pendiente');
select is((select status || '/' || (retry_at - now())::text from public.exam_attempts where id = current_setting('test.i1')::uuid),
  'pendiente_ia/00:05:00', 'pendiente_ia, reintento en 5 minutos');
select is((select u.used from public.exam_attempts a join public.ai_usage u on u.id = a.ai_hold_id
    where a.id = current_setting('test.i1')::uuid), 26, 'cobrando lo que costó la llamada fallida');
select is(public.exam_status('00000000-0000-4000-8000-00000000000a', 'examen', pg_temp.g()) -> 'pending', '[]'::jsonb,
  'antes del plazo no está pendiente para calificar');
select is(public.exam_claim(current_setting('test.i1')::uuid), '{"error": "not_claimable"}'::jsonb, 'ni se toma');
select is(public.exam_status('00000000-0000-4000-8000-00000000000a', 'examen', pg_temp.g()) -> 'attempt' ->> 'status',
  'pendiente_ia', 'estado muestra el intento pendiente');
-- Sin calibración vigente, el pendiente se sigue viendo (intento en curso antes que calibración).
select is(public.exam_start('00000000-0000-4000-8000-00000000000a', 'examen', pg_temp.g('otro')), '{"error": "attempt_open"}'::jsonb,
  'con un pendiente no empieza otro, aunque la combinación cambie');
update public.exam_attempts set retry_at = now() - interval '1 second' where id = current_setting('test.i1')::uuid;
select is(public.exam_status('00000000-0000-4000-8000-00000000000a', 'examen', pg_temp.g()) -> 'pending',
  jsonb_build_array(current_setting('test.i1')), 'pasado el plazo, estado lo lista para reintentar');
select set_config('test.l3', public.exam_claim(current_setting('test.i1')::uuid) ->> 'lease', true);
select isnt(current_setting('test.l3'), null, 'y se vuelve a tomar');
select is(public.exam_grade_answer(current_setting('test.i1')::uuid, 10, 0, '{"empty": true}', null,
    current_setting('test.l3')::uuid), '{"ok": true}'::jsonb, 'la vacía vale 0 sin cobrar');
-- Día no gastado mientras estuvo pendiente: el intento empezó ayer y se califica hoy.
update public.exam_attempts set day = day - 1 where id = current_setting('test.i1')::uuid;
update public.exam_settings set review_percent = 100;
select is(public.exam_finalize(current_setting('test.i1')::uuid, '{"read": 0, "write": 40, "listen": null, "speak": null, "total": 20}',
    false, current_setting('test.l3')::uuid) ->> 'ok', 'true', 'con todas las escrituras con nota, finaliza');
select ok((select review_flag from public.exam_attempts where id = current_setting('test.i1')::uuid),
  'con review_percent 100 queda marcado para revisión');
select is((select u.used || '/' || (u.settled_at is not null) from public.exam_attempts a join public.ai_usage u on u.id = a.ai_hold_id
    where a.id = current_setting('test.i1')::uuid), '26/true', 'el aparte queda en lo cobrado');
select is(public.exam_status('00000000-0000-4000-8000-00000000000a', 'examen', pg_temp.g()) -> 'can_start', 'true'::jsonb,
  'el pendiente de ayer calificado hoy no gasta el día de hoy');

-- Muestra con 0 % y cupo del aparte ----------------------------------------------------------------------------

update public.exam_settings set review_percent = 0;
select set_config('test.i2', public.exam_start('00000000-0000-4000-8000-00000000000b', 'examen', pg_temp.g()) ->> 'attempt_id', true);
select pg_temp.ir(current_setting('test.i2')::uuid, 'write');
select public.exam_submit('00000000-0000-4000-8000-00000000000b', current_setting('test.i2')::uuid);
select set_config('test.l4', public.exam_claim(current_setting('test.i2')::uuid) ->> 'lease', true);
-- Sin reserva: con ella, la prueba habla comprueba que toma otro aparte.
update public.exam_settings set ai_reserve = 0;
update public.ai_usage set used = held where id = (select ai_hold_id from public.exam_attempts where id = current_setting('test.i2')::uuid);
select ok(not public.exam_ai_room(current_setting('test.i2')::uuid), 'con el aparte gastado y sin reserva no queda cupo');
update public.exam_attempts set ai_hold_id = null where id = current_setting('test.i2')::uuid;
select ok(not public.exam_ai_room(current_setting('test.i2')::uuid), 'sin aparte tampoco');
select public.exam_grade_answer(current_setting('test.i2')::uuid, s, 0, '{"empty": true}', null, current_setting('test.l4')::uuid)
from unnest(array[9, 10]) s;
select is(public.exam_finalize(current_setting('test.i2')::uuid, '{"read": 0, "write": 0, "listen": null, "speak": null, "total": 0}',
    false, current_setting('test.l4')::uuid) ->> 'ok', 'true', 'finaliza');
select ok(not (select review_flag from public.exam_attempts where id = current_setting('test.i2')::uuid),
  'con review_percent 0 no se marca');

-- Borrar la cuenta ----------------------------------------------------------------------------------------------

delete from auth.users where id = '00000000-0000-4000-8000-00000000000a';
select is((select count(*)::integer from public.exam_attempts where user_id = '00000000-0000-4000-8000-00000000000a'), 0,
  'borrar la cuenta borra sus intentos y respuestas escritas');
delete from auth.users where id = '00000000-0000-4000-8000-0000000000ee';
select is((select count(*)::integer from public.exam_calibration where created_by is null), 39,
  'borrar a quien calibró conserva la calibración');

select * from finish();
rollback;
