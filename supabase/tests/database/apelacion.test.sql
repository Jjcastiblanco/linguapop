-- Apelación de la nota (épica examen de nivel, historia 10; AD-38, AD-40, AD-48). Se corre con `pnpm db:test`.
-- En la transacción `now()` no avanza: otra hora se simula cambiando las fechas del intento.
begin;
select plan(84);

delete from public.exam_attempts;
insert into auth.users (id, instance_id, aud, role, email)
select ('00000000-0000-4000-8000-00000000000' || x)::uuid, '00000000-0000-0000-0000-000000000000', 'authenticated',
  'authenticated', x || '@prueba.test'
from unnest(array['a', 'b', 'c', 'd', 'e', 'f']) x;
insert into public.exam_items (item_key, version, level, skill, kind, prompt, options)
select 'apelacion-' || s, 1, 'A1', s, 'examen', '{"question": "tarea"}', '[]'
from unnest(array['read', 'write', 'speak']) s;

create function pg_temp.u(x text) returns uuid language sql as $$
  select ('00000000-0000-4000-8000-00000000000' || x)::uuid
$$;
create function pg_temp.i(n text) returns uuid language sql as $$
  select ('00000000-0000-4000-8000-0000000001' || n)::uuid
$$;
create function pg_temp.notas(w integer, s integer, t integer) returns jsonb language sql as $$
  select jsonb_build_object('read', 100, 'listen', null, 'write', w, 'speak', s, 'total', t)
$$;
-- Un examen calificado hoy y reprobado: lectura (1), dos escrituras (17, 18) y dos hablas (19, 20); la 20 sin audio.
create function pg_temp.examen(n text, x text, p_mode text default 'examen', p_passed boolean default false) returns uuid
  language plpgsql as $$
declare v_id uuid := pg_temp.i(n);
begin
  insert into public.exam_attempts (id, user_id, mode, level, status, settings, day, data_epoch, started_at, graded_at,
    scores, passed)
  values (v_id, pg_temp.u(x), p_mode, 'A1', 'calificado',
    '{"read": {"count": 1}, "listen": {"count": 0}, "write": {"count": 2}, "speak": {"count": 2}}',
    public.exam_today(), (select epoch from public.data_epoch), now() - interval '1 minute', now(),
    pg_temp.notas(50, 25, 58), p_passed);
  insert into public.exam_answers (attempt_id, slot, skill, item_id, item_version, answer, transcript, score, detail)
  select v_id, t.slot, t.skill, i.id, 1, t.answer, t.transcript, t.score, t.detail::jsonb
  from (values
    (1, 'read', 'a', null, 100, null),
    (17, 'write', 'My dog is big.', null, 40, '{"criteria": {}}'),
    (18, 'write', 'I like pizza.', null, 60, '{"criteria": {}}'),
    (19, 'speak', null, 'my house is small', 50, '{"criteria": {}}'),
    (20, 'speak', null, null, 0, '{"no_audio": true}')
  ) t(slot, skill, answer, transcript, score, detail)
  join public.exam_items i on i.item_key = 'apelacion-' || t.skill;
  return v_id;
end;
$$;
create function pg_temp.apelar(n text, x text, p_skills text[] default array['write'],
  p_reason text default 'Creo que mi texto estaba bien') returns jsonb language sql as $$
  select public.exam_appeal(pg_temp.u(x), pg_temp.i(n), p_skills, p_reason)
$$;
create function pg_temp.resolver(n text, p_marks text[], p_reason text default 'Sí se entiende') returns text
  language sql as $$ select public.exam_appeal_resolve(pg_temp.i(n), p_marks, p_reason) $$;
-- Lo que manda la función `examen` con las dos escrituras en 85.
create function pg_temp.aplicar(n text, p_passed boolean default true, p_score integer default 85) returns jsonb
  language sql as $$
  select public.exam_appeal_apply(pg_temp.i(n),
    jsonb_build_object('17', jsonb_build_object('marks', 's t n s s', 'score', p_score),
      '18', jsonb_build_object('marks', 's t n s s', 'score', p_score)),
    pg_temp.notas(p_score, 25, 70), p_passed)
$$;
create function pg_temp.estado(x text) returns jsonb language sql as $$
  select public.exam_status(pg_temp.u(x), 'examen', null)
$$;
create function pg_temp.fila(n text) returns text language sql as $$
  select p.status from public.exam_appeals p where p.attempt_id = pg_temp.i(n)
$$;
create function pg_temp.eventos(x text) returns text language sql as $$
  select string_agg(type || coalesce(':' || (payload ->> 'revision'), ''), ',' order by type)
  from public.progress_events where user_id = pg_temp.u(x)
$$;
create function pg_temp.no() returns jsonb language sql as $$
  select '{"error": "invalid", "detalle": "no_apelable"}'::jsonb
$$;
create function pg_temp.ok(p_created boolean) returns jsonb language sql as $$
  select jsonb_build_object('ok', true, 'created', p_created, 'status', 'en_revision')
$$;

-- Permisos ------------------------------------------------------------------------------------------------------

select ok((select relrowsecurity from pg_class where oid = 'public.exam_appeals'::regclass)
  and not exists (select 1 from pg_policies where tablename = 'exam_appeals'), 'RLS sin políticas');
select is((select count(*)::integer from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname in ('exam_appeal', 'exam_appeal_apply', 'exam_appeals_json',
      'exam_appeals_ready', 'exam_today_result', 'exam_attempt_current', 'exam_in_progress', 'exam_answer_reviewable')
      and has_function_privilege('service_role', p.oid, 'execute')
      and not has_function_privilege('anon', p.oid, 'execute')
      and not has_function_privilege('authenticated', p.oid, 'execute')), 8, 'las de la función, solo service_role');
select is((select count(*)::integer from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname in ('exam_appeal_resolve', 'exam_appeals_waiting')
      and not has_function_privilege('service_role', p.oid, 'execute')
      and not has_function_privilege('anon', p.oid, 'execute')
      and not has_function_privilege('authenticated', p.oid, 'execute')), 2, 'resolver y contar, ni service_role');

-- Apelar ----------------------------------------------------------------------------------------------------------

select pg_temp.examen('a1', 'a');
select is((select revision from public.exam_attempts where id = pg_temp.i('a1')), 1, 'un intento nace con revisión 1');
select is(pg_temp.estado('a') -> 'appeals', '[]'::jsonb, 'sin apelaciones, lista vacía');
select is(pg_temp.apelar('a1', 'b'), pg_temp.no(), 'un intento ajeno no se apela');
select is(pg_temp.apelar('ff', 'a'), pg_temp.no(), 'ni uno que no existe');
select is(pg_temp.apelar('a1', 'a', array['read']), pg_temp.no(), 'ni una habilidad sin IA');
select is(pg_temp.apelar('a1', 'a', array['write', 'read']), pg_temp.no(), 'ni junto a una que sí');
select is(pg_temp.apelar('a1', 'a', '{}'), pg_temp.no(), 'ni ninguna');
select is(pg_temp.apelar('a1', 'a', array['write'], '   corta    '), '{"error": "invalid"}'::jsonb,
  'la razón se mide sin los espacios de los extremos');
select is(pg_temp.apelar('a1', 'a', array['write'], repeat('x', 501)), '{"error": "invalid"}'::jsonb, 'hasta 500');
select is(pg_temp.apelar('a1', 'a', array['write'], null), '{"error": "invalid"}'::jsonb, 'sin razón, tampoco');
select is((select count(*)::integer from public.exam_appeals), 0, 'nada quedó guardado');
select is(public.exam_appeals_waiting(), 0, 'ni hay nada que avisar');

select is(pg_temp.apelar('a1', 'a', array['write'], E'  diez letras\n '), pg_temp.ok(true), 'A apela su escritura');
select is((select reason from public.exam_appeals), 'diez letras', 'la razón queda sin espacios en los extremos');
select is(pg_temp.apelar('a1', 'a', array['speak'], 'otra razón distinta'), pg_temp.ok(false),
  'otra vez: devuelve la que existe');
select is((select skills::text || reason from public.exam_appeals), '{write}diez letras', 'sin cambiarla');
select is(pg_temp.estado('a') -> 'appeals', jsonb_build_array(jsonb_build_object('attempt_id', pg_temp.i('a1'),
  'level', 'A1', 'skills', '["write"]'::jsonb, 'status', 'en_revision', 'revision', 1)), 'estado: en revisión');
select is(pg_temp.estado('a') -> 'appeals_ready', '[]'::jsonb, 'nada que aplicar todavía');
select is(public.exam_appeals_waiting(), 1, 'una que espera a Jhon');

-- No apelables
select pg_temp.examen('b1', 'b', 'simulacro');
select is(pg_temp.apelar('b1', 'b'), pg_temp.no(), 'un simulacro no se apela');
select pg_temp.examen('b2', 'b', 'examen', true);
select is(pg_temp.apelar('b2', 'b'), pg_temp.no(), 'ni un aprobado');
update public.exam_attempts set passed = false, status = 'pendiente_ia' where id = pg_temp.i('b2');
select is(pg_temp.apelar('b2', 'b'), pg_temp.no(), 'ni uno sin nota');
update public.exam_attempts set status = 'calificado' where id = pg_temp.i('b2');
update public.exam_answers set detail = '{"empty": true}', transcript = '', score = 0
  where attempt_id = pg_temp.i('b2') and slot = 19;
select is(pg_temp.apelar('b2', 'b', array['speak']), pg_temp.no(), 'ni una habilidad con todas sus tareas vacías');
select is(pg_temp.apelar('b2', 'b', array['write', 'speak']), pg_temp.no(), 'ni las dos si una está vacía');
-- Los dos lados de la medianoche de Bogotá.
update public.exam_attempts set day = public.exam_today() - 1,
  graded_at = public.exam_reopens_at(public.exam_today() - 1) - interval '1 second' where id = pg_temp.i('b2');
select is(pg_temp.apelar('b2', 'b'), pg_temp.no(), 'calificado ayer a las 23:59:59: ya no');
select is(pg_temp.estado('b') -> 'result', 'null'::jsonb, 'como el resultado de hoy');
update public.exam_attempts set graded_at = public.exam_reopens_at(public.exam_today() - 1) where id = pg_temp.i('b2');
select is(pg_temp.estado('b') -> 'result' ->> 'attempt_id', pg_temp.i('b2')::text, 'empezado ayer y calificado hoy a las 0:00');
update public.profiles set progress_reset_at = now() where id = pg_temp.u('b');
select is(pg_temp.apelar('b2', 'b'), pg_temp.no(), 'anterior al reinicio: no');
update public.profiles set progress_reset_at = null where id = pg_temp.u('b');
update public.exam_attempts set data_epoch = data_epoch + 1 where id = pg_temp.i('b2');
select is(pg_temp.apelar('b2', 'b'), pg_temp.no(), 'de otra época: no');
update public.exam_attempts set data_epoch = data_epoch - 1 where id = pg_temp.i('b2');
select is(pg_temp.apelar('b2', 'b'), pg_temp.ok(true), 'y con todo en orden, sí');
update public.exam_attempts set day = day - 3, graded_at = graded_at - interval '3 days' where id = pg_temp.i('b2');
select is(pg_temp.apelar('b2', 'b'), pg_temp.ok(false), 'otro día, repetirla sigue devolviendo la que existe');

-- Resolver ----------------------------------------------------------------------------------------------------------

select throws_like($$ select pg_temp.resolver('ff', array['17 s t n s s']) $$, 'no hay un intento%', 'id que no existe');
select throws_like($$ select pg_temp.resolver('b1', array['17 s t n s s']) $$, '%no tiene apelación', 'intento sin apelación');
select throws_like($$ select pg_temp.resolver('a1', array['17 s t n s s', '18 s t n s']) $$, '%tarea 18 no valen%', 'marcas incompletas');
select throws_like($$ select pg_temp.resolver('a1', array['17 s x n s s', '18 s t n s s']) $$, '%tarea 17 no valen%', 'letra que no existe');
select throws_like($$ select pg_temp.resolver('a1', array['s t n s s']) $$, '%no empieza con el número%', 'sin el número');
select throws_like($$ select pg_temp.resolver('a1', array['17 s t n s s', '17 s t n s s']) $$, '%17 está repetida', 'repetida');
select throws_like($$ select pg_temp.resolver('a1', array['17 s t n s s', '19 s t n s s']) $$, '%19 no es de esta apelación',
  'de una habilidad que no apeló');
select throws_like($$ select pg_temp.resolver('a1', array['17 s t n s s']) $$, 'faltan las marcas de la tarea 18', 'faltante');
select throws_like($$ select pg_temp.resolver('a1', null) $$, 'faltan las marcas de la tarea 17, 18', 'sin marcas');
select throws_like($$ select pg_temp.resolver('a1', array['17 s t n s s', '18 s t n s s'], '  ') $$, 'escribe tu razón%', 'sin razón');
select is(pg_temp.fila('a1'), 'en_revision', 'ningún error guardó nada');
select is(pg_temp.aplicar('a1'), '{"error": "not_resolved"}'::jsonb, 'sin resolver no se aplica');

select lives_ok($$ select pg_temp.resolver('a1', array['17 s n s n n', ' 18  S T N S S '], 'primera') $$,
  'se guarda; espacios de más y mayúsculas valen');
select is((select marks from public.exam_appeals where attempt_id = pg_temp.i('a1')),
  '{"17": "s n s n n", "18": "s t n s s"}'::jsonb, 'las marcas, por tarea');
select is(public.exam_appeals_waiting(), 1, 'resuelta ya no espera a Jhon (queda la de B)');
select is(pg_temp.estado('a') -> 'appeals' -> 0 ->> 'status', 'en_revision', 'la persona la sigue viendo en revisión');
select ok(not (pg_temp.estado('a') -> 'appeals' -> 0) ?| array['answer', 'marks', 'scores'], 'sin nada de Jhon todavía');
select is(pg_temp.aplicar('a1'), '{"error": "stale"}'::jsonb, 'con marcas que ya no son las guardadas no se aplica');
select lives_ok($$ select pg_temp.resolver('a1', array['17 s t n s s', '18 s t n s s'], ' Sí se entiende ') $$,
  'Jhon se equivocó: la corre otra vez');
select is((select marks ->> '17' || '/' || answer from public.exam_appeals where attempt_id = pg_temp.i('a1')),
  's t n s s/Sí se entiende', 'y reemplaza marcas y razón');
select is(pg_temp.estado('a') -> 'appeals_ready' -> 0 -> 'answers' -> 1, '{"slot": 17, "skill": "write", "score": 40}'::jsonb,
  'lista para aplicar, con las notas de la IA');

-- Aplicar -----------------------------------------------------------------------------------------------------------

-- Examen en curso
insert into public.exam_attempts (id, user_id, mode, level, status, settings, day, data_epoch)
values (pg_temp.i('a2'), pg_temp.u('a'), 'examen', 'A1', 'abierto', '{}', public.exam_today(), 1);
select is((select string_agg(pg_temp.aplicar('a1') ->> 'error', ',')
  from unnest(array['abierto']) s), 'busy', 'con un examen abierto espera');
update public.exam_attempts set status = 'enviado' where id = pg_temp.i('a2');
select is(pg_temp.aplicar('a1') ->> 'error', 'busy', 'enviado, también');
update public.exam_attempts set status = 'vencido' where id = pg_temp.i('a2');
select is(pg_temp.aplicar('a1') ->> 'error', 'busy', 'vencido, también');
update public.exam_attempts set status = 'calificando', lease_until = now() + interval '1 minute' where id = pg_temp.i('a2');
select is(pg_temp.aplicar('a1') ->> 'error', 'busy', 'calificando, también');
select is(public.exam_appeals_ready(pg_temp.u('a')), '[]'::jsonb, 'y no sale como lista');
update public.exam_attempts set status = 'pendiente_ia', retry_at = now() + interval '1 hour' where id = pg_temp.i('a2');
select is(jsonb_array_length(public.exam_appeals_ready(pg_temp.u('a'))), 1, 'uno que espera a la IA no la frena');
update public.exam_attempts set mode = 'simulacro', status = 'abierto' where id = pg_temp.i('a2');
select is(jsonb_array_length(public.exam_appeals_ready(pg_temp.u('a'))), 1, 'ni un simulacro abierto');

select throws_ok($$ select pg_temp.aplicar('a1', true, 59) $$, '22023', null, 'una nota por debajo de la IA se rechaza');
select throws_ok($$ select public.exam_appeal_apply(pg_temp.i('a1'), '{"17": {"marks": "s t n s s", "score": 85},
  "18": {"marks": "s t n s s", "score": 85}}', '{"total": 70}', true) $$, '23514', null, 'si el evento no vale, falla');
select is((select a.revision || '/' || p.status || '/' || (a.scores ->> 'total') from public.exam_attempts a
  join public.exam_appeals p on p.attempt_id = a.id where a.id = pg_temp.i('a1')), '1/resuelta/58', 'y no queda nada a medias');

select set_config('test.graded', (select graded_at::text from public.exam_attempts where id = pg_temp.i('a1')), true);
select is(pg_temp.aplicar('a1'), '{"ok": true, "applied": true, "events": true}'::jsonb, 'se aplica');
select is((select jsonb_build_array(revision, passed, scores ->> 'total', graded_at::text = current_setting('test.graded'))
  from public.exam_attempts where id = pg_temp.i('a1')), '[2, true, "70", true]'::jsonb,
  'revisión 2 y nota nueva, sin tocar graded_at');
select is((select jsonb_build_array(status, previous_scores ->> 'total', previous_passed, ai_slot_scores, final_slot_scores)
  from public.exam_appeals where attempt_id = pg_temp.i('a1')),
  '["aplicada", "58", false, {"17": 40, "18": 60}, {"17": 85, "18": 85}]'::jsonb, 'queda el rastro');
select is((select string_agg(score::text, ',' order by slot) from public.exam_answers where attempt_id = pg_temp.i('a1')),
  '100,40,60,50,0', 'la nota de la IA no se toca');
select is(pg_temp.eventos('a'), 'server.exam_attempt@1:2,server.level_passed@1', 'eventos: intento con revisión 2 y nivel');
select is((select id from public.progress_events where user_id = pg_temp.u('a') and type = 'server.exam_attempt@1'),
  public.exam_attempt_event_id(pg_temp.i('a1'), 2), 'con el id v5 de la revisión');
select is(public.exam_current_level(pg_temp.u('a')), 'A2', 'y se abre A2');
select is(pg_temp.aplicar('a1'), '{"ok": true, "applied": false}'::jsonb, 'otra vez: ok sin cambios');
select is(pg_temp.eventos('a'), 'server.exam_attempt@1:2,server.level_passed@1', 'ni eventos de más');
select throws_like($$ select pg_temp.resolver('a1', array['17 s t n s s', '18 s t n s s']) $$, '%ya se aplicó%',
  'aplicada ya no se corrige');
select is(pg_temp.estado('a') -> 'appeals' -> 0, jsonb_build_object('attempt_id', pg_temp.i('a1'), 'level', 'A1',
  'skills', '["write"]'::jsonb, 'status', 'aplicada', 'revision', 2, 'answer', 'Sí se entiende',
  'previous_scores', pg_temp.notas(50, 25, 58), 'scores', pg_temp.notas(85, 25, 70), 'passed', true), 'estado: la nota corregida');

-- Tarea sin audio dentro de una habilidad apelada
select pg_temp.examen('c1', 'c');
select is(pg_temp.apelar('c1', 'c', array['speak', 'write', 'speak']), pg_temp.ok(true), 'C apela las dos');
select throws_like($$ select pg_temp.resolver('c1', array['17 s t n s s', '18 s t n s s', '19 s t n s s', '20 s t n s s']) $$,
  '%tarea 20 no tiene respuesta%', 'la tarea sin audio no se marca');
select lives_ok($$ select pg_temp.resolver('c1', array['17 s t n s s', '18 s t n s s', '19 s t n s s']) $$, 'sin ella, sí');

-- Nivel ya aprobado con otro intento
select public.insert_server_event(pg_temp.u('b'), 'server.level_passed@1', '{"level": "A1"}', now(),
  public.exam_level_passed_id(pg_temp.u('b'), 'A1'));
select pg_temp.resolver('b2', array['17 s t n s s', '18 s t n s s']);
select is(pg_temp.aplicar('b2') ->> 'events', 'true', 'nivel ya aprobado: se aplica');
select is(pg_temp.eventos('b'), 'server.exam_attempt@1:2,server.level_passed@1', 'sin duplicar el nivel');

-- Reinicio mientras esperaba
select pg_temp.examen('d1', 'd');
select pg_temp.apelar('d1', 'd');
select pg_temp.resolver('d1', array['17 s t n s s', '18 s t n s s']);
update public.profiles set progress_reset_at = now() where id = pg_temp.u('d');
select is(pg_temp.aplicar('d1'), '{"ok": true, "applied": true, "events": false}'::jsonb, 'tras un reinicio se guarda sin eventos');
select is(coalesce(pg_temp.eventos('d'), '-') || (pg_temp.estado('d') ->> 'appeals'), '-[]', 'sin nivel, y Perfil ya no la muestra');

-- Lista: hasta 5, primero las que esperan
select pg_temp.examen('e' || n, 'e') from generate_series(1, 6) n;
insert into public.exam_appeals (attempt_id, skills, reason, created_at)
select pg_temp.i('e' || n), array['write'], 'una razón cualquiera', now() - make_interval(days => n)
from generate_series(1, 6) n;
update public.exam_appeals set status = 'aplicada', marks = '{}', answer = 'x', resolved_at = now(), applied_at = now(),
  previous_scores = '{}', previous_passed = false, ai_slot_scores = '{}', final_slot_scores = '{}'
where attempt_id = pg_temp.i('e1');
-- La más vieja es la del resultado de hoy: entra, igual que la última aplicada, y sale la que sobra.
update public.exam_attempts set graded_at = now() + interval '1 second' where id = pg_temp.i('e6');
select is((select string_agg(right(x ->> 'attempt_id', 2), ',') from jsonb_array_elements(pg_temp.estado('e') -> 'appeals') x),
  'e2,e3,e4,e6,e1', 'hasta 5, las que esperan primero, con la de hoy y la última aplicada');

select * from finish();
rollback;
