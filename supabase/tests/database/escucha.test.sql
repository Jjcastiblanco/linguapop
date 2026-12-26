-- Sección de escucha del examen (épica examen de nivel, historia 3; AD-42, AD-47, AD-50, AD-51). Se corre con
-- `pnpm db:test`. En la transacción `now()` no avanza: los plazos se mueven con update. Antes de cada cambio de rol
-- se limpia la sesión.
begin;
select plan(61);

delete from public.exam_attempts;
delete from public.exam_item_keys;
delete from public.exam_items;
-- Lectura y escucha, sin escritura ni habla (las cubren las pruebas escritura-con-ia y habla).
update public.exam_settings set write_count = 0, speak_count = 0;

insert into auth.users (id, instance_id, aud, role, email)
values
  ('00000000-0000-4000-8000-00000000000a', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'a@prueba.test'),
  ('00000000-0000-4000-8000-00000000000b', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'b@prueba.test'),
  ('00000000-0000-4000-8000-0000000000ee', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'p@prueba.test');
insert into public.feature_flag_accounts (key, user_id)
select 'curriculo_nuevo', u from unnest(array[
  '00000000-0000-4000-8000-00000000000a', '00000000-0000-4000-8000-00000000000b']::uuid[]) u;
update public.profiles set role = 'publisher' where id = '00000000-0000-4000-8000-0000000000ee';

-- Nombre del audio de una frase, como lo calcula el guion (aquí basta un hash de 64 hexadecimales).
create function pg_temp.audio(p_transcript text) returns text
  language sql as $$
  select encode(sha256(convert_to(p_transcript, 'UTF8')), 'hex') || '.mp3'
$$;

create function pg_temp.frase(i integer, p_kind text default 'examen') returns text
  language sql as $$
  select 'Hi, I am Ana and I want ' || i || ' cups of tea' || case when p_kind = 'simulacro' then ' later' else '' end || '.'
$$;

-- Banco A1: `n_read` lecturas y `n_listen` escuchas (clave siempre «b») de un tipo.
create function pg_temp.banco(n_read integer, n_listen integer, p_kind text default 'examen') returns jsonb
  language sql as $$
  select jsonb_build_object('items',
    coalesce((select jsonb_agg(jsonb_build_object(
      'id', 'r-' || p_kind || '-' || i, 'version', 1, 'level', 'A1', 'skill', 'read', 'kind', p_kind,
      'passage', 'Texto ' || p_kind || ' ' || i, 'question', 'Lectura ' || i || '?',
      'options', jsonb_build_array(jsonb_build_object('id', 'a', 'text', 'no'), jsonb_build_object('id', 'b', 'text', 'sí'),
        jsonb_build_object('id', 'c', 'text', 'tal vez'), jsonb_build_object('id', 'd', 'text', 'nunca')),
      'answer', 'b')) from generate_series(1, n_read) i), '[]'::jsonb)
    || coalesce((select jsonb_agg(jsonb_build_object(
      'id', 'l-' || p_kind || '-' || i, 'version', 1, 'level', 'A1', 'skill', 'listen', 'kind', p_kind,
      'transcript', pg_temp.frase(i, p_kind), 'audio', pg_temp.audio(pg_temp.frase(i, p_kind)),
      'question', 'What does Ana want?',
      'options', jsonb_build_array(jsonb_build_object('id', 'a', 'text', 'coffee'), jsonb_build_object('id', 'b', 'text', i || ' teas'),
        jsonb_build_object('id', 'c', 'text', 'water'), jsonb_build_object('id', 'd', 'text', 'milk')),
      'answer', 'b')) from generate_series(1, n_listen) i), '[]'::jsonb))
$$;

-- La primera escucha del banco con un cambio.
create function pg_temp.escucha(p_cambio jsonb) returns jsonb
  language sql as $$
  select jsonb_build_object('items', (pg_temp.banco(24, 24) -> 'items') - 24 || jsonb_build_array(
    (pg_temp.banco(24, 24) -> 'items' -> 24) || p_cambio))
$$;

-- Posición (en el orden mostrado) de la opción `p_id` de un slot.
create function pg_temp.posicion(p_attempt uuid, p_slot integer, p_id text) returns integer
  language sql as $$
  select (ord.n - 1)::integer
  from public.exam_answers an, jsonb_array_elements_text(an.option_order) with ordinality as ord(id, n)
  where an.attempt_id = p_attempt and an.slot = p_slot and ord.id = p_id
$$;

-- Ajustes, bucket y permisos -------------------------------------------------------------------------------

select is((select listen_count from public.exam_settings), 8, 'el examen pide 8 preguntas de escucha');
select is((select public::text || ' ' || file_size_limit || ' ' || array_to_string(allowed_mime_types, ',')
    from storage.buckets where id = 'examen-audio'), 'false 1048576 audio/mpeg',
  'el bucket examen-audio es privado, de MP3 de hasta 1 MiB');
select is((select array_agg(p.policyname || ':' || p.cmd || ':' || array_to_string(p.roles, ',') order by p.policyname)
    from pg_policies p where p.schemaname = 'storage' and p.tablename = 'objects'
      and (coalesce(p.qual, '') || coalesce(p.with_check, '')) like '%examen-audio%'),
  array['examen_audio_insert_publisher:INSERT:authenticated', 'examen_audio_select_publisher:SELECT:authenticated'],
  'solo dos políticas tocan examen-audio: subir y leer, para sesiones');
select ok((select p.with_check from pg_policies p where p.policyname = 'examen_audio_insert_publisher') ~ 'publisher'
    and (select p.with_check from pg_policies p where p.policyname = 'examen_audio_insert_publisher') ~ '0-9a-f\]\{64\}'
    and (select p.qual from pg_policies p where p.policyname = 'examen_audio_select_publisher') ~ 'publisher',
  'y las dos exigen el rol publicador; subir, además, el nombre por hash');
select is((select array_agg(r.rolname::text order by r.rolname) from pg_roles r
    where r.rolname in ('anon', 'authenticated', 'service_role')
      and has_function_privilege(r.oid, 'public.exam_listen(uuid, uuid, integer, boolean)', 'execute')),
  array['service_role'], 'exam_listen solo lo ejecuta service_role');
select ok(has_function_privilege('authenticated', 'public.exam_load_bank(jsonb)', 'execute')
    and not has_function_privilege('authenticated', 'public.exam_status(uuid, text, jsonb)', 'execute')
    and not has_function_privilege('authenticated', 'public.exam_questions(uuid)', 'execute'),
  'las recreadas conservan sus permisos');
select ok(not has_column_privilege('authenticated', 'public.exam_item_keys', 'transcript', 'select')
    and not has_column_privilege('anon', 'public.exam_item_keys', 'transcript', 'select')
    and not has_column_privilege('authenticated', 'public.exam_items', 'audio_path', 'select'),
  'ningún cliente lee la frase ni la ruta del audio');

-- El bucket con la sesión: una estudiante no sube ni ve; la publicadora sí, solo con nombre por hash.
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-00000000000a', true);
select throws_ok($$ insert into storage.objects (bucket_id, name) values ('examen-audio', $$ || quote_literal(pg_temp.audio('x')) || $$) $$,
  '42501', null, 'una estudiante no sube audio del examen');
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-0000000000ee', true);
select throws_ok($$ insert into storage.objects (bucket_id, name) values ('examen-audio', 'pregunta-1.mp3') $$,
  '42501', null, 'la publicadora no sube con un nombre que no es hash');
select lives_ok($$ insert into storage.objects (bucket_id, name) values ('examen-audio', $$ || quote_literal(pg_temp.audio('x')) || $$) $$,
  'la publicadora sube con nombre por hash');
select is((select count(*)::integer from storage.objects where bucket_id = 'examen-audio' and name = pg_temp.audio('x')), 1,
  'y lo ve');
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-00000000000a', true);
select is((select count(*)::integer from storage.objects where bucket_id = 'examen-audio'), 0,
  'una estudiante no ve el audio del examen');
reset role;
set local role anon;
select set_config('request.jwt.claim.sub', '', true);
select is((select count(*)::integer from storage.objects where bucket_id = 'examen-audio'), 0, 'anon tampoco');
reset role;

-- Carga del banco con escucha --------------------------------------------------------------------------------

-- Audio en el bucket para las escuchas del examen y del simulacro de la prueba, menos la 24 del examen.
insert into storage.objects (bucket_id, name)
select 'examen-audio', pg_temp.audio(pg_temp.frase(i, k))
from generate_series(1, 24) i, unnest(array['examen', 'simulacro']) k
where not (i = 24 and k = 'examen')
on conflict do nothing;

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-0000000000ee', true);
select throws_like($$ select public.exam_load_bank(pg_temp.banco(24, 24)) $$,
  '%audio de la pregunta de escucha l-examen-24 no está en el bucket%', 'sin el objeto en el bucket revierte');
reset role;
insert into storage.objects (bucket_id, name) values ('examen-audio', pg_temp.audio(pg_temp.frase(24)));
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-0000000000ee', true);
select throws_like($$ select public.exam_load_bank(pg_temp.escucha('{"transcript": null}')) $$,
  '%escucha l-examen-1 no trae su transcript%', 'una escucha sin transcript revierte');
select throws_like($$ select public.exam_load_bank(pg_temp.escucha('{"transcript": "  "}')) $$,
  '%escucha l-examen-1 no trae su transcript%', 'una escucha con transcript vacío revierte');
select throws_like($$ select public.exam_load_bank(pg_temp.escucha('{"passage": "Ana wants tea."}')) $$,
  '%escucha l-examen-1 no lleva passage%', 'una escucha con passage revierte');
select throws_like($$ select public.exam_load_bank(pg_temp.escucha('{"audio": "pregunta-1.mp3"}')) $$,
  '%escucha l-examen-1 no trae el nombre de su audio%', 'una escucha con un nombre de audio que no es hash revierte');
select throws_like($$ select public.exam_load_bank(jsonb_build_object('items', jsonb_build_array(
    (pg_temp.banco(1, 0) -> 'items' -> 0) || '{"transcript": "Hello."}'::jsonb))) $$,
  '%r-examen-1 no es de escucha%', 'una lectura con transcript revierte');
select throws_like($$ select public.exam_load_bank(pg_temp.banco(24, 23)) $$,
  '%banco corto: A1 examen listen tiene 23%', 'con menos de 3 × 8 escuchas revierte');
select is(public.exam_load_bank(pg_temp.banco(24, 24)) -> 'nuevas', '48'::jsonb, 'con el audio en el bucket carga las 48');
select is(public.exam_load_bank(pg_temp.banco(24, 24)) -> 'sin_cambios', '48'::jsonb, 'cargar lo mismo no inserta nada');
select throws_ok($$ select public.exam_load_bank(pg_temp.escucha(jsonb_build_object(
    'transcript', pg_temp.frase(2), 'audio', pg_temp.audio(pg_temp.frase(2))))) $$, '23505', null,
  'otra frase con la misma versión revierte');
select throws_ok($$ select public.exam_load_bank(pg_temp.escucha(jsonb_build_object('audio', pg_temp.audio(pg_temp.frase(2))))) $$,
  '23505', null, 'otro audio con la misma versión revierte');
-- Cruce con el simulacro: por la frase, no por el enunciado (todas preguntan «What does Ana want?»).
select throws_like($$ select public.exam_load_bank(pg_temp.banco(24, 24, 'simulacro')
    || jsonb_build_object('items', (pg_temp.banco(24, 24, 'simulacro') -> 'items')
      || jsonb_build_array((pg_temp.banco(0, 1, 'simulacro') -> 'items' -> 0)
        || jsonb_build_object('id', 's-repetida', 'transcript', '  hi, I am ANA and i want 1 cups of tea. ')))) $$,
  '%a la vez en examen y en simulacro%', 'una escucha del simulacro con la frase de una del examen revierte');
select lives_ok($$ select public.exam_load_bank(pg_temp.banco(24, 24, 'simulacro')) $$,
  'el simulacro con el mismo enunciado y otras frases carga');
reset role;
select is((select count(*)::integer from public.exam_items i join public.exam_item_keys k on k.item_id = i.id
    where i.skill = 'listen' and i.audio_path = pg_temp.audio(k.transcript) and k.correct_option = 'b'), 48,
  'cada escucha guarda su ruta en exam_items y su frase junto a la clave');
select is((select count(*)::integer from public.exam_items i where i.skill = 'read' and i.audio_path is null), 48,
  'las lecturas no tienen audio');
select is((select count(*)::integer from public.exam_items i where i.prompt ? 'transcript' or i.prompt ? 'audio'), 0,
  'el enunciado no lleva la frase ni el audio');

-- Deja un intento en la sección `p_skill`, recién empezada (el paso a paso lo prueba plazo-por-seccion).
create function pg_temp.ir(p_attempt uuid, p_skill text) returns void language sql as $$
  update public.exam_attempts set section = p_skill, section_started_at = now(), section_closed_at = null
  where id = p_attempt
$$;

-- Estado: `plays` sin frase ni ruta -------------------------------------------------------------------------------

-- Simulacro aprobado (historia 8): sin él, el examen no se empieza. `p_cuando` para que quede después de un reinicio.
create function pg_temp.simulacro(p_user uuid, p_cuando timestamptz default now()) returns uuid language sql as $$
  select public.insert_server_event(p_user, 'server.mock_passed@1',
    jsonb_build_object('attempt_id', gen_random_uuid(), 'level', 'A1'), p_cuando)
$$;
select pg_temp.simulacro(u) from unnest(array['00000000-0000-4000-8000-00000000000a', '00000000-0000-4000-8000-00000000000b']::uuid[]) u;

select is(public.exam_start('00000000-0000-4000-8000-00000000000a', 'examen', null) ? 'attempt_id', true,
  'A empieza un examen de lectura y escucha');
create temporary table t_intento as
  select a.id from public.exam_attempts a where a.user_id = '00000000-0000-4000-8000-00000000000a';
select is((select string_agg(an.skill, ',' order by an.slot) from public.exam_answers an
    where an.attempt_id = (select id from t_intento)),
  'read,read,read,read,read,read,read,read,listen,listen,listen,listen,listen,listen,listen,listen',
  '8 de lectura y luego 8 de escucha');
select is((select count(*)::integer from jsonb_array_elements(
      public.exam_status('00000000-0000-4000-8000-00000000000a', 'examen', null) -> 'attempt' -> 'questions') q
    where q ->> 'skill' = 'read' and not q ? 'plays'), 8, 'las lecturas no traen plays');
select pg_temp.ir((select id from t_intento), 'listen');
create temporary table t_estado as
  select public.exam_status('00000000-0000-4000-8000-00000000000a', 'examen', null) as e;
select is((select jsonb_agg(q -> 'plays' order by (q ->> 'slot')::integer) from t_estado,
    jsonb_array_elements(e -> 'attempt' -> 'questions') q where q ->> 'skill' = 'listen'),
  '[0, 0, 0, 0, 0, 0, 0, 0]'::jsonb, 'cada escucha trae plays 0');
select is((select q -> 'options' -> pg_temp.posicion((select id from t_intento), 9, 'b') from t_estado,
    jsonb_array_elements(e -> 'attempt' -> 'questions') q where (q ->> 'slot')::integer = 9) ->> 0 ~ ' teas$', true,
  'las opciones de la escucha se ven');
select ok((select e::text from t_estado) !~ '(transcript|audio|path|cups of tea|\.mp3|[0-9a-f]{64})',
  'el estado no trae frase, ruta ni nombre del audio');
select is((select e -> 'sections' from t_estado),
  '[{"skill": "read", "count": 8, "minutes": 20}, {"skill": "listen", "count": 8, "minutes": 20}]'::jsonb,
  'secciones de lectura y escucha');

-- escuchar -----------------------------------------------------------------------------------------------------

select is(public.exam_listen('00000000-0000-4000-8000-00000000000a', (select id from t_intento), 1),
  '{"error": "invalid"}'::jsonb, 'un slot de lectura no se escucha');
select is(public.exam_listen('00000000-0000-4000-8000-00000000000a', (select id from t_intento), 99),
  '{"error": "invalid"}'::jsonb, 'un slot que no existe tampoco');
select is(public.exam_listen('00000000-0000-4000-8000-00000000000b', (select id from t_intento), 9),
  '{"error": "invalid", "detalle": "cerrado"}'::jsonb, 'un intento ajeno no se escucha');
select is(public.exam_listen('00000000-0000-4000-8000-00000000000a', (select id from t_intento), 9),
  jsonb_build_object('path', (select i.audio_path from public.exam_answers an join public.exam_items i on i.id = an.item_id
    where an.attempt_id = (select id from t_intento) and an.slot = 9), 'plays', 1),
  'la primera vez cuenta 1 y devuelve la ruta de su audio');
select is(public.exam_listen('00000000-0000-4000-8000-00000000000a', (select id from t_intento), 9, true) -> 'plays',
  '1'::jsonb, 'un reintento dentro de los 30 s vuelve a dar la ruta sin contar');
select is(public.exam_listen('00000000-0000-4000-8000-00000000000a', (select id from t_intento), 9) -> 'plays',
  '2'::jsonb, 'la repetición cuenta 2');
select is(public.exam_listen('00000000-0000-4000-8000-00000000000a', (select id from t_intento), 9),
  '{"error": "invalid", "detalle": "listen_used"}'::jsonb, 'la tercera vez: listen_used');
select is(public.exam_listen('00000000-0000-4000-8000-00000000000a', (select id from t_intento), 9, true) -> 'plays',
  '2'::jsonb, 'tras la repetición, un reintento dentro de la gracia aún firma sin contar');
update public.exam_answers set last_play_at = now() - interval '31 seconds'
where attempt_id = (select id from t_intento) and slot = 9;
select is(public.exam_listen('00000000-0000-4000-8000-00000000000a', (select id from t_intento), 9, true),
  '{"error": "invalid", "detalle": "listen_used"}'::jsonb, 'fuera de la gracia, el reintento ya no sirve');
select is((select plays from public.exam_answers where attempt_id = (select id from t_intento) and slot = 9), 2,
  'el slot queda con 2 reproducciones');
-- Un reintento fuera de la gracia con una repetición disponible cuenta como esa repetición.
select is(public.exam_listen('00000000-0000-4000-8000-00000000000a', (select id from t_intento), 10) -> 'plays',
  '1'::jsonb, 'otro slot empieza en 1');
update public.exam_answers set last_play_at = now() - interval '31 seconds'
where attempt_id = (select id from t_intento) and slot = 10;
select is(public.exam_listen('00000000-0000-4000-8000-00000000000a', (select id from t_intento), 10, true) -> 'plays',
  '2'::jsonb, 'un reintento fuera de la gracia cuenta');

-- Recargar: `estado` restaura lo contado.
select is((select jsonb_agg(q -> 'plays' order by (q ->> 'slot')::integer)
    from jsonb_array_elements(public.exam_status('00000000-0000-4000-8000-00000000000a', 'examen', null)
      -> 'attempt' -> 'questions') q where q ->> 'skill' = 'listen'),
  '[2, 2, 0, 0, 0, 0, 0, 0]'::jsonb, 'estado devuelve las reproducciones contadas');

-- Retoma con ajustes viejos: las secciones son las que copió el intento.
update public.exam_settings set listen_count = 0;
select is(public.exam_status('00000000-0000-4000-8000-00000000000a', 'examen', null) -> 'sections',
  '[{"skill": "read", "count": 8, "minutes": 20}, {"skill": "listen", "count": 8, "minutes": 20}]'::jsonb,
  'con un intento en curso, las secciones salen de sus ajustes aunque cambien los actuales');
select is(public.exam_status('00000000-0000-4000-8000-00000000000b', 'examen', null) -> 'sections',
  '[{"skill": "read", "count": 8, "minutes": 20}]'::jsonb, 'sin intento, de los ajustes actuales');
update public.exam_settings set listen_count = 8;

-- Nota: 6 de 8 escuchas bien → la clave las califica; la lectura toda bien.
create function pg_temp.responder(p_skill text) returns integer language sql as $$
  select count(*)::integer from public.exam_answers an
    where an.attempt_id = (select id from t_intento) and an.skill = p_skill
      and (public.exam_answer('00000000-0000-4000-8000-00000000000a', an.attempt_id, an.slot,
        pg_temp.posicion(an.attempt_id, an.slot, case when an.slot <= 14 then 'b' else 'a' end)) ->> 'ok')::boolean
$$;
select pg_temp.ir((select id from t_intento), 'read');
select set_config('test.leidas', pg_temp.responder('read')::text, true);
select pg_temp.ir((select id from t_intento), 'listen');
select is(current_setting('test.leidas')::integer + pg_temp.responder('listen'), 16, 'responde las 16');
select is(public.exam_submit('00000000-0000-4000-8000-00000000000a', (select id from t_intento)) ->> 'status', 'enviado',
  'envía');
select is(public.exam_listen('00000000-0000-4000-8000-00000000000a', (select id from t_intento), 11),
  '{"error": "invalid", "detalle": "cerrado"}'::jsonb, 'después de enviar no se escucha');
select is((select plays from public.exam_answers where attempt_id = (select id from t_intento) and slot = 11), 0,
  'ni se cuenta');
create temporary table t_claim as select public.exam_claim((select id from t_intento)) as c;
select is((select jsonb_agg(a -> 'score' order by (a ->> 'slot')::integer) from t_claim,
    jsonb_array_elements(c -> 'answers') a where a ->> 'skill' = 'listen'),
  '[100, 100, 100, 100, 100, 100, 0, 0]'::jsonb, 'la escucha se califica por clave: 6 de 8');
select ok((select c::text from t_claim) !~ '(transcript|audio|cups of tea)', 'calificar no saca la frase ni el audio');

-- Vencido: un intento abierto de ayer no se escucha.
select is(public.exam_start('00000000-0000-4000-8000-00000000000b', 'examen', null) ? 'attempt_id', true,
  'B empieza');
update public.exam_attempts set day = public.exam_today() - 1
where user_id = '00000000-0000-4000-8000-00000000000b';
select is(public.exam_listen('00000000-0000-4000-8000-00000000000b',
    (select a.id from public.exam_attempts a where a.user_id = '00000000-0000-4000-8000-00000000000b'), 9),
  '{"error": "invalid", "detalle": "cerrado"}'::jsonb, 'vencido no se escucha');
select is((select a.status from public.exam_attempts a where a.user_id = '00000000-0000-4000-8000-00000000000b'),
  'vencido', 'y queda vencido');

-- Banco sin escucha suficiente: examen cerrado.
delete from public.exam_attempts;
delete from public.exam_items i where i.skill = 'listen' and i.kind = 'examen' and i.item_key <> 'l-examen-1';
select is(public.exam_start('00000000-0000-4000-8000-00000000000a', 'examen', null),
  '{"error": "not_eligible", "detalle": "sin_banco"}'::jsonb, 'con menos de 8 escuchas no se empieza: sin_banco');

select * from finish();
rollback;
