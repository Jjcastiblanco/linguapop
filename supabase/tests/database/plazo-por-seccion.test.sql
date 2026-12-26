-- Plazo por sección, retoma y día gastado (épica examen de nivel, historia 7; AD-38, AD-39, AD-50). Se corre con
-- `pnpm db:test`. En la transacción `now()` no avanza: el paso del tiempo se simula atrasando `section_started_at`, y
-- la medianoche, con minutos de sobra (el plazo se corta en ella) o cambiando `day`.
begin;
select plan(71);

delete from public.exam_attempts;
delete from public.exam_item_keys;
delete from public.exam_items;
delete from public.exam_calibration;
delete from public.ai_usage;
-- Una lectura, una escucha, una escritura y una de habla: slots 1, 2, 3 y 4.
update public.exam_settings set read_count = 1, listen_count = 1, write_count = 1, speak_count = 1,
  read_minutes = 20, listen_minutes = 20, write_minutes = 25, speak_minutes = 15;

insert into auth.users (id, instance_id, aud, role, email)
select ('00000000-0000-4000-8000-00000000000' || x)::uuid, '00000000-0000-0000-0000-000000000000', 'authenticated',
  'authenticated', x || '@prueba.test'
from unnest(array['a', 'b', 'c', 'd', 'e', 'f']) x;
insert into public.feature_flag_accounts (key, user_id)
select 'curriculo_nuevo', ('00000000-0000-4000-8000-00000000000' || x)::uuid from unnest(array['a', 'b', 'c', 'd', 'e', 'f']) x;

insert into public.exam_items (item_key, version, level, skill, kind, prompt, options, audio_path)
values ('r-1', 1, 'A1', 'read', 'examen', '{"question": "Lee"}', '[{"id": "a", "text": "sí"}, {"id": "b", "text": "no"}]', null),
  ('l-1', 1, 'A1', 'listen', 'examen', '{"question": "Oye"}', '[{"id": "a", "text": "sí"}, {"id": "b", "text": "no"}]',
    repeat('ab', 32) || '.mp3'),
  ('w-1', 1, 'A1', 'write', 'examen', '{"question": "Escribe"}', null, null),
  ('s-1', 1, 'A1', 'speak', 'examen', '{"question": "Habla"}', null, null);
insert into public.exam_item_keys (item_id, correct_option)
select id, 'a' from public.exam_items where item_key in ('r-1', 'l-1');
insert into public.exam_calibration (run_id, level, skill, model, prompt_version, slot, item_key, answer, marks,
  reference_score, ai_score, closed_at)
select r.id, 'A1', r.skill, 'm', 'v', n, 'x', 'texto', 's t n s s', 85, 80, now()
from (values ('write', gen_random_uuid()), ('speak', gen_random_uuid())) as r(skill, id), generate_series(1, 10) n;

create function pg_temp.u(x text) returns uuid language sql as $$
  select ('00000000-0000-4000-8000-00000000000' || x)::uuid
$$;
create function pg_temp.g() returns jsonb language sql as $$
  select '{"write": {"model": "m", "version": "v"}, "speak": {"model": "m", "version": "v"}}'::jsonb
$$;
-- El intento más reciente de una persona.
create function pg_temp.i(x text) returns uuid language sql as $$
  select id from public.exam_attempts where user_id = pg_temp.u(x) order by day desc, started_at desc limit 1
$$;
create function pg_temp.empezar(x text) returns jsonb language sql as $$
  select public.exam_start(pg_temp.u(x), 'examen', pg_temp.g())
$$;
create function pg_temp.paso(x text, p_skill text, p_step text) returns jsonb language sql as $$
  select public.exam_section(pg_temp.u(x), pg_temp.i(x), p_skill, p_step)
$$;
create function pg_temp.estado(x text) returns jsonb language sql as $$
  select public.exam_status(pg_temp.u(x), 'examen', pg_temp.g())
$$;
create function pg_temp.seccion(x text) returns jsonb language sql as $$
  select pg_temp.estado(x) -> 'attempt' -> 'section'
$$;
create function pg_temp.enviar(x text) returns jsonb language sql as $$
  select public.exam_submit(pg_temp.u(x), pg_temp.i(x))
$$;
create function pg_temp.responder(x text, p_slot integer default 1, p_choice integer default 0) returns jsonb language sql as $$
  select public.exam_answer(pg_temp.u(x), pg_temp.i(x), p_slot, p_choice)
$$;
create function pg_temp.escribir(x text, p_text text default 'Hola') returns jsonb language sql as $$
  select public.exam_answer_text(pg_temp.u(x), pg_temp.i(x), 3, p_text)
$$;
create function pg_temp.voz(x text) returns jsonb language sql as $$
  select public.exam_voice_take(pg_temp.u(x), pg_temp.i(x), 4)
$$;
create function pg_temp.oir(x text) returns jsonb language sql as $$
  select public.exam_listen(pg_temp.u(x), pg_temp.i(x), 2)
$$;
-- La sección actual empezó hace `p_ago`.
create function pg_temp.hace(x text, p_ago interval) returns void language sql as $$
  update public.exam_attempts set section_started_at = now() - p_ago where id = pg_temp.i(x)
$$;
create function pg_temp.situacion(x text) returns text language sql as $$
  select status from public.exam_attempts where id = pg_temp.i(x)
$$;
-- Segundos enteros hasta la medianoche de Bogotá.
create function pg_temp.medianoche() returns integer language sql as $$
  select floor(extract(epoch from public.exam_reopens_at(public.exam_today()) - now()))::integer
$$;
-- Lo que da una sección de `p_minutes` minutos que empieza ahora (cerca de la medianoche, menos).
create function pg_temp.dura(p_minutes integer) returns integer language sql as $$
  select least(p_minutes * 60, pg_temp.medianoche())
$$;
create function pg_temp.cerrada() returns jsonb language sql as $$
  select '{"error": "invalid", "detalle": "seccion_cerrada"}'::jsonb
$$;

-- Permisos ------------------------------------------------------------------------------------------------------

select is((select count(*)::integer from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname in ('exam_sections', 'exam_last_section', 'exam_section_deadline',
      'exam_section_left', 'exam_section_accepts', 'exam_section_json', 'exam_section')
      and has_function_privilege('service_role', p.oid, 'execute')
      and not has_function_privilege('anon', p.oid, 'execute')
      and not has_function_privilege('authenticated', p.oid, 'execute')), 7,
  'las funciones nuevas solo las ejecuta service_role');
select ok(pg_get_functiondef('public.exam_section(uuid, uuid, text, text)'::regprocedure)
    ~ 'pg_advisory_xact_lock\(hashtextextended\(p_user::text, 0\)\)', 'el paso de sección toma el candado de la persona');

-- Empezar: la primera sección ----------------------------------------------------------------------------------

-- Simulacro aprobado (historia 8): sin él, el examen no se empieza. `p_cuando` para que quede después de un reinicio.
create function pg_temp.simulacro(p_user uuid, p_cuando timestamptz default now()) returns uuid language sql as $$
  select public.insert_server_event(p_user, 'server.mock_passed@1',
    jsonb_build_object('attempt_id', gen_random_uuid(), 'level', 'A1'), p_cuando)
$$;
select pg_temp.simulacro(pg_temp.u(x)) from unnest(array['a', 'b', 'c', 'd', 'e', 'f']) x;

select ok(pg_temp.empezar('a') ? 'attempt_id', 'A empieza');
select is(pg_temp.seccion('a'), jsonb_build_object('skill', 'read', 'open', true, 'remaining_s', pg_temp.dura(20),
    'next', jsonb_build_object('skill', 'listen', 'seconds', pg_temp.dura(20))),
  'abre la lectura con sus minutos y anuncia la escucha');
select is((select string_agg(q ->> 'skill', ',') from jsonb_array_elements(pg_temp.estado('a') -> 'attempt' -> 'questions') q),
  'read', 'solo se ven las preguntas de la sección abierta');
select is(pg_temp.responder('a'), '{"ok": true}'::jsonb, 'responde la lectura');
select is(pg_temp.responder('a', 2), pg_temp.cerrada(), 'la escucha aún no se responde');
select is(pg_temp.oir('a'), pg_temp.cerrada(), 'ni se oye');
select is((select plays from public.exam_answers where attempt_id = pg_temp.i('a') and slot = 2), 0, 'ni cuenta la reproducción');
select is(pg_temp.escribir('a'), pg_temp.cerrada(), 'ni se escribe');
select is(pg_temp.voz('a'), pg_temp.cerrada(), 'ni se sube voz');

-- Retomar: el reloj sigue y nada cambia -----------------------------------------------------------------------------

update public.exam_attempts set settings = jsonb_set(settings, '{read,minutes}', '1') where id = pg_temp.i('a');
select pg_temp.hace('a', '25 seconds');
select is(pg_temp.seccion('a') -> 'remaining_s', to_jsonb(least(35, pg_temp.medianoche())), 'al volver, el tiempo descuenta lo que pasó');
select is(pg_temp.estado('a') -> 'attempt' -> 'questions' -> 0 -> 'answer', '0'::jsonb, 'con lo respondido');
update public.exam_settings set read_minutes = 90;
select is(pg_temp.seccion('a') -> 'remaining_s', to_jsonb(least(35, pg_temp.medianoche())), 'los minutos son los copiados al empezar');
update public.exam_settings set read_minutes = 20;

-- Enviar antes de tiempo ------------------------------------------------------------------------------------------

select is(pg_temp.enviar('a'), '{"error": "invalid", "detalle": "faltan_secciones"}'::jsonb,
  'enviar con secciones por abrir se niega');
select is(pg_temp.situacion('a'), 'abierto', 'y no gasta el intento');

-- Pasar de sección ----------------------------------------------------------------------------------------------

select is(pg_temp.paso('a', 'listen', 'empezar'), '{"error": "invalid", "detalle": "seccion_abierta"}'::jsonb,
  'con la lectura abierta no empieza la escucha');
select is(pg_temp.paso('a', 'listen', 'cerrar'), '{"error": "invalid"}'::jsonb, 'cerrar otra habilidad no vale');
select is(pg_temp.paso('a', 'write', 'empezar'), '{"error": "invalid"}'::jsonb, 'saltarse una sección tampoco');
select is(pg_temp.paso('a', 'otra', 'cerrar'), '{"error": "invalid"}'::jsonb, 'ni una que no existe');
select is(pg_temp.paso('a', 'read', 'otro'), '{"error": "invalid"}'::jsonb, 'ni otro paso');
select is(public.exam_section(pg_temp.u('b'), pg_temp.i('a'), 'read', 'cerrar'),
  '{"error": "invalid", "detalle": "cerrado"}'::jsonb, 'un intento ajeno no se toca');
select is(pg_temp.paso('a', 'read', 'cerrar'), '{"ok": true}'::jsonb, 'termina la lectura');
select is(pg_temp.seccion('a'), jsonb_build_object('skill', 'read', 'open', false, 'remaining_s', 0,
    'next', jsonb_build_object('skill', 'listen', 'seconds', pg_temp.dura(20))),
  'entre secciones: cerrada, con la que sigue');
select is(pg_temp.estado('a') -> 'attempt' -> 'questions', '[]'::jsonb, 'sin preguntas');
select is(pg_temp.responder('a'), pg_temp.cerrada(), 'una sección terminada no se vuelve a responder, aunque quede plazo');
select is(pg_temp.paso('a', 'read', 'cerrar'), '{"ok": true}'::jsonb, 'terminar otra vez no cambia nada');
select is(pg_temp.paso('a', 'read', 'empezar'), '{"ok": true}'::jsonb, 'empezar la misma tampoco');
select is(pg_temp.seccion('a') -> 'open', 'false'::jsonb, 'ni la reabre');
select is(pg_temp.enviar('a') ->> 'detalle', 'faltan_secciones', 'entre secciones tampoco se envía');
select is(pg_temp.paso('a', 'listen', 'empezar'), '{"ok": true}'::jsonb, 'empieza la escucha');
select is(pg_temp.seccion('a') - 'next', jsonb_build_object('skill', 'listen', 'open', true, 'remaining_s', pg_temp.dura(20)),
  'con sus propios minutos desde ahora');
select pg_temp.hace('a', '10 seconds');
select is(pg_temp.paso('a', 'listen', 'empezar'), '{"ok": true}'::jsonb, 'empezarla otra vez (otra pestaña) no falla');
select is((select now() - section_started_at from public.exam_attempts where id = pg_temp.i('a')), interval '10 seconds',
  'ni reinicia el reloj');
select is(pg_temp.paso('a', 'read', 'cerrar'), pg_temp.cerrada(), 'la pestaña que se quedó atrás recibe seccion_cerrada');
select is(pg_temp.responder('a'), pg_temp.cerrada(), 'también al responder');
select is(pg_temp.oir('a') -> 'plays', '1'::jsonb, 'la escucha ya se oye');

-- Plazo cumplido y gracia -----------------------------------------------------------------------------------------

select pg_temp.hace('a', '20 minutes');
select is(pg_temp.seccion('a') - 'next', '{"skill": "listen", "open": false, "remaining_s": 0}'::jsonb,
  'en el plazo exacto la sección ya no está abierta');
select pg_temp.hace('a', '20 minutes 29 seconds');
select is(pg_temp.responder('a', 2), '{"ok": true}'::jsonb, 'un guardado en camino se acepta en la gracia de 30 s');
select pg_temp.hace('a', '20 minutes 30 seconds');
select is(pg_temp.responder('a', 2, 1), pg_temp.cerrada(), 'después, se niega');
select is(pg_temp.estado('a') -> 'attempt' ->> 'status', 'abierto', 'una sección intermedia vencida no vence el intento');
select is((select answer = option_order ->> 0 from public.exam_answers where attempt_id = pg_temp.i('a') and slot = 2), true,
  'y la respuesta no cambia');
select is(pg_temp.paso('a', 'write', 'empezar'), '{"ok": true}'::jsonb, 'vencida la escucha, empieza la escritura sin cerrarla');
select is(pg_temp.escribir('a'), '{"ok": true}'::jsonb, 'y se escribe');
select pg_temp.hace('a', '25 minutes 31 seconds');
select is(pg_temp.escribir('a', 'Tarde'), pg_temp.cerrada(), 'el texto tarde se niega');

-- La última sección: habla, 120 s de gracia -----------------------------------------------------------------------

select pg_temp.paso('a', 'speak', 'empezar');
select is(pg_temp.seccion('a'), jsonb_build_object('skill', 'speak', 'open', true, 'remaining_s', pg_temp.dura(15), 'next', null),
  'la última no tiene siguiente');
select pg_temp.hace('a', '16 minutes 59 seconds');
select is(pg_temp.voz('a') -> 'takes', '0'::jsonb, 'la voz se sube hasta 120 s después del plazo');
select is(pg_temp.seccion('a') - 'skill', '{"open": false, "remaining_s": 0, "next": null}'::jsonb, 'aunque ya no está abierta');
select pg_temp.hace('a', '17 minutes');
select is(pg_temp.voz('a'), '{"error": "invalid", "detalle": "cerrado"}'::jsonb, 'pasada la gracia, el intento vence');
select is(pg_temp.situacion('a'), 'vencido', 'queda vencido');
select is(pg_temp.estado('a') -> 'pending', jsonb_build_array(pg_temp.i('a')), 'y estado lo manda a calificar');
select is(pg_temp.estado('a') -> 'attempt' -> 'section', 'null'::jsonb, 'ya sin sección');
select is(pg_temp.enviar('a'), '{"status": "vencido"}'::jsonb, 'enviarlo ya cerrado devuelve su estado, como antes');
select is(pg_temp.paso('a', 'speak', 'cerrar'), '{"error": "invalid", "detalle": "cerrado"}'::jsonb, 'y no se cambia de sección');

-- Calificado hoy: el día queda gastado y la puerta dice cuándo reabre.
select set_config('t.l', public.exam_claim(pg_temp.i('a')) ->> 'lease', true);
select public.exam_grade_answer(pg_temp.i('a'), s, 0, '{}', null, current_setting('t.l')::uuid) from unnest(array[3, 4]) s;
select public.exam_finalize(pg_temp.i('a'), '{"read": 100, "write": 0, "listen": 0, "speak": 0, "total": 25}', false,
  current_setting('t.l')::uuid);
select is(jsonb_build_array(pg_temp.estado('a') -> 'blocked', pg_temp.estado('a') -> 'reopens_at',
    pg_temp.estado('a') -> 'result' -> 'attempt_id'),
  jsonb_build_array('attempt_used', public.exam_reopens_at(public.exam_today()), pg_temp.i('a')),
  'vencido por el plazo también gasta el día: attempt_used con la hora y el resultado');

-- Medianoche: el plazo se corta y no hay gracia ----------------------------------------------------------------------

select pg_temp.empezar('b');
update public.exam_attempts set settings = jsonb_set(jsonb_set(settings, '{read,minutes}', '3000'), '{listen,minutes}', '3000')
where id = pg_temp.i('b');
select is(pg_temp.seccion('b') -> 'remaining_s', to_jsonb(pg_temp.medianoche()), 'una sección no pasa de la medianoche');
select is(pg_temp.seccion('b') -> 'next' -> 'seconds', to_jsonb(pg_temp.medianoche()), 'ni la que sigue');
select pg_temp.responder('b');
update public.exam_attempts set day = day - 1 where id = pg_temp.i('b');
select is(pg_temp.responder('b', 1, 1), '{"error": "invalid", "detalle": "cerrado"}'::jsonb,
  'después de la medianoche no se guarda nada, aunque la sección acabe de empezar');
select is(pg_temp.situacion('b'), 'vencido', 'el intento de ayer vence');
select is(pg_temp.empezar('b'), '{"error": "attempt_open"}'::jsonb, 'sin calificar no se empieza otro');
select set_config('t.c', public.exam_claim(pg_temp.i('b'))::text, true);
select set_config('t.l', current_setting('t.c')::jsonb ->> 'lease', true);
select ok((current_setting('t.c')::jsonb -> 'answers' -> 0 ->> 'score') is not null, 'se califica con lo respondido');
select public.exam_grade_answer(pg_temp.i('b'), 3, 0, '{}', null, current_setting('t.l')::uuid);
select public.exam_finalize(pg_temp.i('b'), '{"read": 0, "write": 0, "listen": 0, "speak": 0, "total": 0}', false,
  current_setting('t.l')::uuid);
select is(pg_temp.estado('b') -> 'can_start', 'true'::jsonb, 'gastó el día de ayer: hoy puede empezar otro');
select ok(pg_temp.empezar('b') ? 'attempt_id', 'y lo empieza');

-- Solo lectura: la primera es la última -------------------------------------------------------------------------------

update public.exam_settings set listen_count = 0, write_count = 0, speak_count = 0;
select pg_temp.empezar('c');
select is(pg_temp.seccion('c') -> 'next', 'null'::jsonb, 'solo lectura: no hay siguiente');
select pg_temp.hace('c', '20 minutes 29 seconds');
select is(pg_temp.estado('c') -> 'attempt' ->> 'status', 'abierto', 'en la gracia de 30 s sigue abierto');
select pg_temp.hace('c', '20 minutes 30 seconds');
select is(pg_temp.estado('c') -> 'attempt' ->> 'status', 'vencido', 'y después vence');
select pg_temp.empezar('d');
select is(pg_temp.enviar('d'), '{"status": "enviado"}'::jsonb, 'desde la última sección se envía');

-- Cantidad 0: se salta -------------------------------------------------------------------------------------------

update public.exam_settings set read_count = 0, listen_count = 1, write_count = 0, speak_count = 1;
select pg_temp.empezar('e');
select is(jsonb_build_array(pg_temp.seccion('e') -> 'skill', pg_temp.seccion('e') -> 'next' -> 'skill'), '["listen", "speak"]'::jsonb,
  'una habilidad sin preguntas no es una sección');

-- Un intento abierto al migrar ----------------------------------------------------------------------------------

update public.exam_settings set read_count = 1, write_count = 1;
select pg_temp.empezar('f');
select pg_temp.responder('f');
update public.exam_attempts set section = null, section_started_at = null, started_at = now() - interval '3 hours'
where id = pg_temp.i('f');
select is(jsonb_build_array(pg_temp.seccion('f'), pg_temp.estado('f') -> 'attempt' -> 'status'), '[null, "abierto"]'::jsonb,
  'sin sección, el cálculo no falla ni vence el intento');
-- La misma sentencia de la migración, tal como se aplicó.
do $$
begin
  execute (select s from supabase_migrations.schema_migrations m, unnest(m.statements) s
    where m.version = '20261227000000' and s ~ 'section_started_at = now\(\)\s+where status = ''abierto''');
end;
$$;
select is(pg_temp.seccion('f') - 'next', jsonb_build_object('skill', 'read', 'open', true, 'remaining_s', pg_temp.dura(20)),
  'la migración lo deja en su primera sección, desde ahora');
select is(pg_temp.estado('f') -> 'attempt' -> 'questions' -> 0 -> 'answer', '0'::jsonb, 'con sus respuestas');

select * from finish();
rollback;
