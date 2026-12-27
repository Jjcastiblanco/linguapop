-- Sección de habla del examen (épica examen de nivel, historia 6; AD-38, AD-42 a AD-46, AD-50). Se corre con
-- `pnpm db:test`. En la transacción `now()` no avanza: los plazos se mueven con update. Subir se simula con una fila
-- en `storage.objects`; borrar (que en la realidad hace la API de Storage), con `storage.allow_delete_query`.
begin;
select plan(82);

delete from public.exam_attempts;
delete from public.exam_item_keys;
delete from public.exam_items;
delete from public.exam_calibration;
delete from public.ai_usage;
delete from public.exam_voice_cleanup;
select set_config('storage.allow_delete_query', 'true', true);
delete from storage.objects where bucket_id = 'examen-voz';
-- Una lectura, una escritura y dos de habla, para seguir los slots a ojo: 1, 2, 3 y 4.
create temporary table t_ajustes as select * from public.exam_settings;
update public.exam_settings set read_count = 1, listen_count = 0, write_count = 1;

insert into auth.users (id, instance_id, aud, role, email)
select ('00000000-0000-4000-8000-00000000000' || x)::uuid, '00000000-0000-0000-0000-000000000000', 'authenticated',
  'authenticated', x || '@prueba.test'
from unnest(array['a', 'b', 'c', 'd', 'e']) x;
insert into public.feature_flag_accounts (key, user_id)
select 'curriculo_nuevo', ('00000000-0000-4000-8000-00000000000' || x)::uuid from unnest(array['a', 'b', 'c', 'd', 'e']) x;

insert into public.exam_items (item_key, version, level, skill, kind, prompt, options)
values ('r-1', 1, 'A1', 'read', 'examen', '{"question": "Lee"}', '[{"id": "a", "text": "sí"}, {"id": "b", "text": "no"}]'),
  ('w-1', 1, 'A1', 'write', 'examen', '{"question": "Escribe"}', null),
  ('s-1', 1, 'A1', 'speak', 'examen', '{"question": "Habla", "passage": "Mira"}', null),
  ('s-2', 1, 'A1', 'speak', 'examen', '{"question": "Habla", "passage": "Mira"}', null);
insert into public.exam_item_keys (item_id, correct_option) select id, 'a' from public.exam_items where item_key = 'r-1';

create function pg_temp.u(x text) returns uuid language sql as $$
  select ('00000000-0000-4000-8000-00000000000' || x)::uuid
$$;
create function pg_temp.calibrar(p_skill text) returns void language sql as $$
  insert into public.exam_calibration (run_id, level, skill, model, prompt_version, slot, item_key, answer, marks,
    reference_score, ai_score, closed_at)
  select r.id, 'A1', p_skill, 'm', p_skill || '-v', n, 'x', 'texto', 's t n s s', 85, 80, now()
  from (select gen_random_uuid() as id) r, generate_series(1, 10) n
$$;
create function pg_temp.g() returns jsonb language sql as $$
  select '{"write": {"model": "m", "version": "write-v"}, "speak": {"model": "m", "version": "speak-v"}}'::jsonb
$$;
-- El intento más reciente de una persona.
create function pg_temp.i(x text) returns uuid language sql as $$
  select id from public.exam_attempts where user_id = pg_temp.u(x) order by started_at desc limit 1
$$;
-- Empieza y pasa al habla, la última sección (el paso a paso lo prueba plazo-por-seccion).
create function pg_temp.empezar(x text) returns uuid language plpgsql as $$
declare
  v_id uuid := (public.exam_start(pg_temp.u(x), 'examen', pg_temp.g()) ->> 'attempt_id')::uuid;
begin
  update public.exam_attempts set section = 'speak' where id = v_id;
  return v_id;
end;
$$;
create function pg_temp.toma(x text, p_slot integer, p_rerecord boolean default false) returns jsonb language sql as $$
  select public.exam_voice_take(pg_temp.u(x), pg_temp.i(x), p_slot, p_rerecord)
$$;
create function pg_temp.subir(x text, p_slot integer, p_take integer, p_edad interval default '0') returns void
  language sql as $$
  insert into storage.objects (bucket_id, name, created_at)
  values ('examen-voz', public.exam_voice_path(pg_temp.u(x), pg_temp.i(x), p_slot, p_take), now() - p_edad)
$$;
create function pg_temp.estado(x text) returns jsonb language sql as $$
  select public.exam_status(pg_temp.u(x), 'examen', pg_temp.g())
$$;
create function pg_temp.reclamar(x text) returns jsonb language sql as $$
  select public.exam_claim(pg_temp.i(x))
$$;
create function pg_temp.slot(c jsonb, p_slot integer) returns jsonb language sql as $$
  select a from jsonb_array_elements(c -> 'answers') a where (a ->> 'slot')::integer = p_slot
$$;
create function pg_temp.situacion(x text) returns text language sql as $$
  select status from public.exam_attempts where id = pg_temp.i(x)
$$;
create function pg_temp.vencidas() returns text[] language sql as $$
  select coalesce(array_agg(p order by p), '{}') from jsonb_array_elements_text(public.exam_voice_expired() -> 'paths') p
$$;

-- Ajustes, bucket y permisos -----------------------------------------------------------------------------------

select is((select speak_count from t_ajustes), 2, 'el examen pide 2 tareas de habla');
select is((select public::text || ' ' || file_size_limit || ' ' || array_to_string(allowed_mime_types, ',')
    from storage.buckets where id = 'examen-voz'), 'false 1048576 audio/webm,audio/mp4',
  'el bucket examen-voz es privado, de webm o mp4 de hasta 1 MiB');
select is((select count(*)::integer from pg_policies p where p.schemaname = 'storage' and p.tablename = 'objects'
      and (coalesce(p.qual, '') || coalesce(p.with_check, '')) like '%examen-voz%'), 0,
  'sin políticas: ninguna sesión toca la voz');
select is((select array_agg(p.proname::text order by p.proname) from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname in ('exam_voice_path', 'exam_voice_takes', 'exam_voice_take',
      'exam_save_transcript', 'exam_voice_expired', 'purge_exam_voice', 'exam_status', 'exam_eligibility',
      'exam_claim', 'exam_questions', 'exam_ai_room')
      and has_function_privilege('service_role', p.oid, 'execute')
      and not has_function_privilege('anon', p.oid, 'execute')
      and not has_function_privilege('authenticated', p.oid, 'execute')),
  array['exam_ai_room', 'exam_claim', 'exam_eligibility', 'exam_questions', 'exam_save_transcript', 'exam_status',
    'exam_voice_expired', 'exam_voice_path', 'exam_voice_take', 'exam_voice_takes', 'purge_exam_voice'],
  'las funciones nuevas y recreadas solo las ejecuta service_role');
select ok((select relrowsecurity from pg_class where oid = 'public.exam_voice_cleanup'::regclass)
    and not has_table_privilege('anon', 'public.exam_voice_cleanup', 'select')
    and not has_table_privilege('authenticated', 'public.exam_voice_cleanup', 'select, insert, update, delete'),
  'ningún cliente lee ni cambia la dirección de la limpieza');
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-00000000000a', true);
select throws_ok($$ insert into storage.objects (bucket_id, name) values ('examen-voz', 'x') $$, '42501', null,
  'una sesión no sube voz por su cuenta');
reset role;
select set_config('request.jwt.claim.sub', '', true);

-- Puerta: sin calibrar el habla no se empieza --------------------------------------------------------------------

-- Simulacro aprobado (historia 8): sin él, el examen no se empieza. `p_cuando` para que quede después de un reinicio.
create function pg_temp.simulacro(p_user uuid, p_cuando timestamptz default now()) returns uuid language sql as $$
  select public.insert_server_event(p_user, 'server.mock_passed@1',
    jsonb_build_object('attempt_id', gen_random_uuid(), 'level', 'A1'), p_cuando)
$$;
select pg_temp.simulacro(pg_temp.u(x)) from unnest(array['a', 'b', 'c', 'd', 'e']) x;

select pg_temp.calibrar('write');
select is(public.exam_start(pg_temp.u('a'), 'examen', pg_temp.g()),
  '{"error": "not_eligible", "detalle": "not_calibrated"}'::jsonb, 'con el habla sin calibrar la puerta está cerrada');
select pg_temp.calibrar('speak');
select isnt(pg_temp.empezar('a'), null, 'con las dos calibradas, A empieza');
select is((select string_agg(skill, ',' order by slot) from public.exam_answers where attempt_id = pg_temp.i('a')),
  'read,write,speak,speak', 'el habla va al final');

-- Tomas ------------------------------------------------------------------------------------------------------------

select is(pg_temp.toma('a', 3), jsonb_build_object('path',
    pg_temp.u('a') || '/' || pg_temp.i('a') || '/3-1', 'takes', 0), 'la primera vez: la ruta de la toma 1');
select is(pg_temp.toma('a', 3, true) ->> 'path', pg_temp.u('a') || '/' || pg_temp.i('a') || '/3-1',
  'si la toma 1 no se subió, regrabar pide la misma: no gasta la regrabación');
select is(pg_temp.toma('a', 1), '{"error": "invalid"}'::jsonb, 'un slot de lectura no graba');
select is(pg_temp.toma('a', 9), '{"error": "invalid"}'::jsonb, 'un slot que no existe tampoco');
select is(public.exam_voice_take(pg_temp.u('b'), pg_temp.i('a'), 3),
  '{"error": "invalid", "detalle": "cerrado"}'::jsonb, 'un intento ajeno no da URL');
select is(pg_temp.estado('a') -> 'attempt' -> 'questions' -> 0,
  '{"slot": 3, "skill": "speak", "passage": "Mira", "question": "Habla", "options": [], "answer": null, "text": null, "takes": 0}'::jsonb,
  'estado: el habla sin tomas');
select pg_temp.subir('a', 3, 1);
select is(pg_temp.toma('a', 3), '{"subida": true, "takes": 1}'::jsonb, 'ya subida y sin regrabar: lo dice, sin ruta');
select is(pg_temp.toma('a', 3, true) ->> 'path', pg_temp.u('a') || '/' || pg_temp.i('a') || '/3-2',
  'regrabar: la ruta de la toma 2');
select is(pg_temp.estado('a') -> 'attempt' -> 'questions' -> 0 -> 'takes', '1'::jsonb,
  'takes cuenta las tomas subidas, no las pedidas');
select pg_temp.subir('a', 3, 2);
select is(pg_temp.toma('a', 3, true), '{"error": "invalid", "detalle": "takes_used"}'::jsonb, 'la tercera: takes_used');
select is(pg_temp.toma('a', 3), '{"subida": true, "takes": 2}'::jsonb, 'y sin regrabar sigue diciendo que está subida');
select is(pg_temp.estado('a') -> 'attempt' -> 'questions' -> 0 -> 'takes', '2'::jsonb, 'al recargar, 2 tomas');
select is((select string_agg(q ->> 'slot', ',') from jsonb_array_elements(pg_temp.estado('a') -> 'attempt' -> 'questions') q),
  '3,4', 'en la sección de habla, solo sus tareas');

-- Reclamar: fija la toma ------------------------------------------------------------------------------------------

select public.exam_submit(pg_temp.u('a'), pg_temp.i('a'));
select is(pg_temp.toma('a', 4), '{"error": "invalid", "detalle": "cerrado"}'::jsonb, 'después de enviar no hay URL');
select set_config('t.c', pg_temp.reclamar('a')::text, true);
select set_config('t.l', current_setting('t.c')::jsonb ->> 'lease', true);
select is(pg_temp.slot(current_setting('t.c')::jsonb, 3), jsonb_build_object('slot', 3, 'skill', 'speak', 'score', null,
    'voice', pg_temp.u('a') || '/' || pg_temp.i('a') || '/3-2', 'question', 'Habla', 'passage', 'Mira'),
  'el arriendo trae la última toma y el enunciado, sin transcripción todavía');
select is(pg_temp.slot(current_setting('t.c')::jsonb, 4), '{"slot": 4, "skill": "speak", "score": 0}'::jsonb,
  'sin ninguna toma, el habla queda en 0');
-- Una subida tardía con una URL vieja no cambia nada.
select pg_temp.subir('a', 4, 1);
select is(public.exam_release(pg_temp.i('a'), current_setting('t.l')::uuid), '{"ok": true}'::jsonb, 'se libera');
select set_config('t.c', pg_temp.reclamar('a')::text, true);
select set_config('t.l', current_setting('t.c')::jsonb ->> 'lease', true);
select is(pg_temp.slot(current_setting('t.c')::jsonb, 4) -> 'score', '0'::jsonb, 'la subida tardía no cambia el 0');

-- Transcripción: una vez, con arriendo, cobrada ------------------------------------------------------------------

select is(public.exam_save_transcript(pg_temp.i('a'), 3, 'My name is A.', '{"audio_seconds": 60}', gen_random_uuid()),
  '{"error": "lease"}'::jsonb, 'sin el arriendo no se guarda');
select throws_ok(format('select public.exam_save_transcript(%L, 3, repeat(%L, 2001), null, %L)', pg_temp.i('a'), 'x',
    current_setting('t.l')), '22023', null, 'más de 2.000 caracteres es un error');
select is(public.exam_save_transcript(pg_temp.i('a'), 3, 'My name is A.', '{"audio_seconds": 60}', current_setting('t.l')::uuid),
  '{"ok": true}'::jsonb, 'con el arriendo se guarda');
select is((select u.used from public.exam_attempts a join public.ai_usage u on u.id = a.ai_hold_id
    where a.id = pg_temp.i('a')), 47, 'y cobra Whisper al aparte del intento');
select is(public.exam_save_transcript(pg_temp.i('a'), 3, 'Otra', '{"audio_seconds": 60}', current_setting('t.l')::uuid),
  '{"error": "transcribed"}'::jsonb, 'una sola vez');
select is(public.exam_save_transcript(pg_temp.i('a'), 4, 'Tarde', null, current_setting('t.l')::uuid),
  '{"error": "transcribed"}'::jsonb, 'ni en un slot que ya tiene nota');
-- Falla la calificación: al retomar, la transcripción sigue y no se vuelve a pagar.
select public.exam_mark_pending_ai(pg_temp.i('a'), current_setting('t.l')::uuid, null);
update public.exam_attempts set retry_at = now() where id = pg_temp.i('a');
select set_config('t.c', pg_temp.reclamar('a')::text, true);
select set_config('t.l', current_setting('t.c')::jsonb ->> 'lease', true);
select is(pg_temp.slot(current_setting('t.c')::jsonb, 3) ->> 'transcript', 'My name is A.',
  'al retomar, el arriendo trae la transcripción guardada');
select ok((pg_temp.estado('a'))::text !~ 'My name|/3-2|transcript|voice', 'estado no muestra ni la transcripción ni la ruta');
select is(public.exam_grade_answer(pg_temp.i('a'), 3, 80, '{"criteria": {}}', '{"input_tokens": 300}', current_setting('t.l')::uuid),
  '{"ok": true}'::jsonb, 'la nota del habla se guarda');
select is(public.exam_finalize(pg_temp.i('a'), '{"read": 0, "write": 0, "listen": null, "speak": 40, "total": 13}', false,
    current_setting('t.l')::uuid), '{"error": "ungraded"}'::jsonb, 'sin la nota de la escritura no finaliza');
select public.exam_grade_answer(pg_temp.i('a'), 2, 0, '{"empty": true}', null, current_setting('t.l')::uuid);
select is(public.exam_finalize(pg_temp.i('a'), '{"read": 0, "write": 0, "listen": null, "speak": 40, "total": 13}', false,
    current_setting('t.l')::uuid) ->> 'ok', 'true', 'con todas las notas, sí');

-- Silencio: '' es transcrita, no pendiente ------------------------------------------------------------------------

select pg_temp.empezar('b');
select pg_temp.subir('b', 3, 1);
select public.exam_submit(pg_temp.u('b'), pg_temp.i('b'));
select set_config('t.l', pg_temp.reclamar('b') ->> 'lease', true);
select is(public.exam_save_transcript(pg_temp.i('b'), 3, '', '{"audio_seconds": 5}', current_setting('t.l')::uuid),
  '{"ok": true}'::jsonb, 'una transcripción vacía se guarda');
select public.exam_release(pg_temp.i('b'), current_setting('t.l')::uuid);
select set_config('t.c', pg_temp.reclamar('b')::text, true);
select set_config('t.l', current_setting('t.c')::jsonb ->> 'lease', true);
select is(pg_temp.slot(current_setting('t.c')::jsonb, 3) -> 'transcript', '""'::jsonb, 'y se distingue de sin transcribir');

-- Cupo: otro aparte, uno por día ----------------------------------------------------------------------------------

select ok(public.exam_ai_room(pg_temp.i('b')), 'con cupo en el aparte');
select set_config('t.h', (select ai_hold_id::text from public.exam_attempts where id = pg_temp.i('b')), true);
update public.ai_usage set used = held where id = current_setting('t.h')::uuid;
update public.exam_settings set ai_reserve = 0;
select ok(not public.exam_ai_room(pg_temp.i('b')), 'agotado y sin reserva: no hay cupo');
update public.exam_settings set ai_reserve = 4000;
select ok(public.exam_ai_room(pg_temp.i('b')), 'agotado con reserva: toma otro aparte');
select is((select (a.ai_hold_id <> current_setting('t.h')::uuid) || '/' || u.used || '/' || u.held || '/'
      || (select settled_at is not null from public.ai_usage where id = current_setting('t.h')::uuid)
    from public.exam_attempts a join public.ai_usage u on u.id = a.ai_hold_id where a.id = pg_temp.i('b')),
  'true/0/250/true', 'el intento queda con el aparte nuevo y el anterior se cierra');
update public.ai_usage set used = held where id = (select ai_hold_id from public.exam_attempts where id = pg_temp.i('b'));
select ok(not public.exam_ai_room(pg_temp.i('b')), 'el segundo del mismo día, no');
update public.exam_attempts set ai_extra_day = ai_extra_day - 1 where id = pg_temp.i('b');
select ok(public.exam_ai_room(pg_temp.i('b')), 'al otro día, otra vez');

-- Limpieza ----------------------------------------------------------------------------------------------------------

-- Todo lo subido hasta aquí es reciente.
select is(pg_temp.vencidas(), '{}', 'nada vencido: nada que borrar');
-- A ya está calificado: su audio viejo se borra sin tocar el intento.
update storage.objects set created_at = now() - interval '48 hours'
where bucket_id = 'examen-voz' and name like pg_temp.u('a') || '/%/3-%';
select is(pg_temp.vencidas(), array[pg_temp.u('a') || '/' || pg_temp.i('a') || '/3-1',
    pg_temp.u('a') || '/' || pg_temp.i('a') || '/3-2'], 'audio de más de 47 h: se borra');
select is(pg_temp.situacion('a'), 'calificado', 'y el intento calificado no cambia');
-- Repetir no hace daño: sigue devolviendo lo que aún no se borró.
select is(array_length(pg_temp.vencidas(), 1), 2, 'si el borrado falló, la siguiente corrida lo vuelve a pedir');
delete from storage.objects where bucket_id = 'examen-voz' and name like pg_temp.u('a') || '%';
select is(pg_temp.vencidas(), '{}', 'borrado, ya no sale');

-- B tiene el arriendo vigente: se salta. Ya transcrito, tampoco se anula después.
update storage.objects set created_at = now() - interval '48 hours'
where bucket_id = 'examen-voz' and name like pg_temp.u('b') || '%';
select is(pg_temp.vencidas(), '{}', 'con el arriendo vigente no se toca');
select is(pg_temp.situacion('b'), 'calificando', 'ni se anula');
update public.exam_attempts set lease_until = now() - interval '1 second' where id = pg_temp.i('b');
select is(array_length(pg_temp.vencidas(), 1), 1, 'vencido el arriendo, el audio ya transcrito se borra');
select is(pg_temp.situacion('b'), 'calificando', 'y el intento sigue: su transcripción está guardada');

-- C: audio vencido sin transcribir, con el arriendo vencido: anulado.
select pg_temp.empezar('c');
select pg_temp.subir('c', 3, 1, '46 hours 59 minutes');
select pg_temp.subir('c', 4, 1);
select public.exam_submit(pg_temp.u('c'), pg_temp.i('c'));
select set_config('t.l', pg_temp.reclamar('c') ->> 'lease', true);
update public.exam_attempts set lease_until = now() - interval '1 second' where id = pg_temp.i('c');
delete from storage.objects where bucket_id = 'examen-voz' and name like pg_temp.u('b') || '%';
select is(pg_temp.vencidas(), '{}', 'antes de las 47 h no se borra');
select is(pg_temp.situacion('c'), 'calificando', 'ni se anula');
update storage.objects set created_at = now() - interval '47 hours 1 minute'
where bucket_id = 'examen-voz' and name = public.exam_voice_path(pg_temp.u('c'), pg_temp.i('c'), 3, 1);
select is(pg_temp.vencidas(), array[public.exam_voice_path(pg_temp.u('c'), pg_temp.i('c'), 3, 1)],
  'pasadas las 47 h sale solo la ruta vencida');
select is((select status || '/' || (scores is null) || '/' || (lease_token is null) || '/'
      || (select settled_at is not null from public.ai_usage u where u.id = a.ai_hold_id)
    from public.exam_attempts a where a.id = pg_temp.i('c')), 'anulado/true/true/true',
  'el intento queda anulado, sin nota, sin arriendo y con el aparte cerrado');
select is((select count(*)::integer from public.progress_events where user_id = pg_temp.u('c')
    and type <> 'server.mock_passed@1'), 0, 'sin eventos');
-- Quien calificaba tarde ya no puede escribir.
select is(public.exam_save_transcript(pg_temp.i('c'), 3, 'x', null, current_setting('t.l')::uuid), '{"error": "lease"}'::jsonb,
  'una calificación tardía no guarda la transcripción');
select is(public.exam_claim(pg_temp.i('c')), '{"error": "not_claimable"}'::jsonb, 'un anulado no se reclama');
select is(pg_temp.estado('c') -> 'annulled', jsonb_build_object('attempt_id', pg_temp.i('c'), 'level', 'A1'),
  'estado avisa del intento anulado');
select is(jsonb_build_array(pg_temp.estado('c') -> 'attempt', pg_temp.estado('c') -> 'can_start', pg_temp.estado('c') -> 'result',
    pg_temp.estado('c') -> 'pending'), '[null, true, null, []]'::jsonb, 'no es un intento en curso y puede empezar otro hoy');
update public.exam_attempts set started_at = started_at - interval '2 days' where id = pg_temp.i('c');
select isnt(pg_temp.empezar('c'), null, 'empieza otro el mismo día');
select is(pg_temp.estado('c') -> 'annulled', 'null'::jsonb, 'y el aviso desaparece');
select is((select count(*)::integer from public.exam_attempts where user_id = pg_temp.u('c')), 2, 'el anulado se conserva');

-- La toma 1 vencida no anula si la que vale es la 2; al vencer la 2, sí (intento abierto que nadie retomó).
select pg_temp.subir('c', 3, 1, '48 hours');
select pg_temp.subir('c', 3, 2, '46 hours');
select ok(public.exam_voice_path(pg_temp.u('c'), pg_temp.i('c'), 3, 1) = any (pg_temp.vencidas()), 'la toma 1 vieja se borra');
select is(pg_temp.situacion('c'), 'abierto', 'sin anular: vale la 2');
update storage.objects set created_at = now() - interval '48 hours'
where bucket_id = 'examen-voz' and name = public.exam_voice_path(pg_temp.u('c'), pg_temp.i('c'), 3, 2);
select ok(public.exam_voice_path(pg_temp.u('c'), pg_temp.i('c'), 3, 2) = any (pg_temp.vencidas()), 'la 2 vencida también');
select is(pg_temp.situacion('c'), 'anulado', 'y ahora se anula');

-- D nunca grabó: pasado el tiempo no se anula; vence y el habla vale 0.
select pg_temp.empezar('d');
update public.exam_attempts set started_at = now() - interval '3 days', day = public.exam_today() - 3 where id = pg_temp.i('d');
select pg_temp.vencidas();
select is(pg_temp.situacion('d'), 'abierto', 'sin grabación no se anula');
select set_config('t.c', pg_temp.reclamar('d')::text, true);
select is(jsonb_build_array(pg_temp.slot(current_setting('t.c')::jsonb, 3) -> 'score',
    pg_temp.slot(current_setting('t.c')::jsonb, 4) -> 'score'), '[0, 0]'::jsonb, 'vencido, el habla vale 0');

-- E: la toma fijada se perdió del bucket sin transcribir: pasado el plazo se anula en vez de quedar trabado.
select pg_temp.empezar('e');
select pg_temp.subir('e', 3, 1);
select public.exam_submit(pg_temp.u('e'), pg_temp.i('e'));
select public.exam_release(pg_temp.i('e'), (pg_temp.reclamar('e') ->> 'lease')::uuid);
delete from storage.objects where bucket_id = 'examen-voz' and name like pg_temp.u('e') || '%';
select pg_temp.vencidas();
select is(pg_temp.situacion('e'), 'enviado', 'un audio que falta espera hasta el plazo');
update public.exam_attempts set started_at = now() - interval '48 hours' where id = pg_temp.i('e');
select pg_temp.vencidas();
select is(pg_temp.situacion('e'), 'anulado', 'y luego se anula');

-- Cuenta borrada: su voz sale enseguida, aunque sea reciente.
delete from storage.objects where bucket_id = 'examen-voz';
update public.exam_attempts set started_at = started_at - interval '1 day' where user_id = pg_temp.u('e');
select pg_temp.empezar('e');
select pg_temp.subir('e', 3, 1);
select set_config('t.p', public.exam_voice_path(pg_temp.u('e'), pg_temp.i('e'), 3, 1), true);
select is(pg_temp.vencidas(), '{}', 'con cuenta y reciente, no');
delete from auth.users where id = pg_temp.u('e');
select is(pg_temp.vencidas(), array[current_setting('t.p')], 'sin cuenta, sí');

-- Trabajo cada hora ------------------------------------------------------------------------------------------------

select is((select schedule || ' ' || command from cron.job where jobname = 'purge-exam-voice'),
  '23 * * * * select public.purge_exam_voice()', 'el trabajo corre cada hora');
create temporary table t_cola as select count(*) as n from net.http_request_queue;
select lives_ok('select public.purge_exam_voice()', 'sin dirección solo avisa');
select is((select count(*) from net.http_request_queue), (select n from t_cola), 'y no llama a nadie');
select throws_ok($$ insert into public.exam_voice_cleanup (function_url) values ('https://x.test/otra') $$, '23514', null,
  'la dirección tiene que ser la de la función examen');
insert into public.exam_voice_cleanup (function_url) values ('http://kong:8000/functions/v1/examen');
select public.purge_exam_voice();
select is((select method || ' ' || url || ' ' || convert_from(body, 'UTF8') || ' ' || timeout_milliseconds
    from net.http_request_queue order by id desc limit 1),
  'POST http://kong:8000/functions/v1/examen {"op": "limpiar"} 60000', 'con dirección llama a limpiar con 60 s de tope');

select * from finish();
rollback;
