-- Paquetes de contenido por nivel (AD-17, AD-19). Se corre con `pnpm db:test`.
begin;
select plan(49);

insert into auth.users (id, instance_id, aud, role, email)
values
  ('00000000-0000-4000-8000-0000000000d1', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'estudiante-nivel@prueba.test'),
  ('00000000-0000-4000-8000-0000000000d2', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'autor-nivel@prueba.test'),
  ('00000000-0000-4000-8000-0000000000d3', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'publicador-nivel@prueba.test');
update public.profiles set role = 'author' where id = '00000000-0000-4000-8000-0000000000d2';
update public.profiles set role = 'publisher' where id = '00000000-0000-4000-8000-0000000000d3';

-- Parte de paquetes vacíos (todo se deshace al terminar) y anota los punteros de la versión 1.
delete from public.content_pack_latest;
delete from public.content_pack;
select set_config('prueba.v1_antes',
  (select coalesce(string_agg(schema_version || ':' || snapshot_id, ',' order by schema_version), '')
   from public.content_latest), true);

-- Sin sesión ---------------------------------------------------------------------------------
set local role anon;
select set_config('request.jwt.claim.sub', '', true);
select throws_ok(
  $$ select public.save_pack_draft('A1', '{"schemaVersion": 2, "level": "A1", "units": [{"id": "u-a", "level": "A1"}]}') $$,
  '42501', null, 'sin sesión no se guarda un borrador');
select throws_ok(
  $$ select public.publish_pack('A1', 1, now()) $$, '42501', null, 'sin sesión no se publica');
select throws_ok(
  $$ select nextval('public.content_pack_version_seq') $$, '42501', null,
  'sin sesión no se toma una versión de la secuencia');

-- Estudiante ---------------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-0000000000d1', true);

select throws_ok(
  $$ select public.save_pack_draft('A1', '{"schemaVersion": 2, "level": "A1", "units": [{"id": "u-a", "level": "A1"}]}') $$,
  '42501', 'solo autores y publicadores guardan borradores', 'un estudiante no guarda borradores');
select throws_ok(
  $$ select public.discard_pack_draft('A1') $$, '42501', null, 'un estudiante no descarta borradores');
select throws_ok(
  $$ select public.publish_pack('A1', 1, now()) $$,
  '42501', 'solo un publicador publica', 'un estudiante no publica');
select throws_ok(
  $$ insert into public.content_pack (level, version, content) values ('A1', 999, '{}') $$,
  '42501', null, 'nadie escribe en la tabla de paquetes directamente');
select throws_ok(
  $$ select nextval('public.content_pack_version_seq') $$, '42501', null,
  'un cliente no toma versiones de la secuencia');

-- Autor --------------------------------------------------------------------------------------
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-0000000000d2', true);

select lives_ok(
  $$ select public.save_pack_draft('A1', '{"schemaVersion": 2, "level": "A1", "units": [{"id": "u-a1", "level": "A1"}]}') $$,
  'un autor guarda el borrador de A1');
select is((select count(*)::int from public.content_pack where status = 'draft' and level = 'A1'), 1,
  'el autor ve el borrador de A1 que guardó');
select set_config('prueba.version_a1',
  (select version::text from public.content_pack where level = 'A1' and status = 'draft'), true);
select is(
  (select version::text from public.save_pack_draft('A1', '{"schemaVersion": 2, "level": "A1", "units": [{"id": "u-a1-bis", "level": "A1"}]}')),
  current_setting('prueba.version_a1'),
  'guardar de nuevo reemplaza el borrador del nivel y conserva su versión');
select is((select count(*)::int from public.content_pack where level = 'A1'), 1,
  'sigue habiendo un solo borrador de A1');
select is((select content #>> '{units,0,id}' from public.content_pack where level = 'A1'), 'u-a1-bis',
  'el borrador tiene el contenido nuevo');
select is((select updated_by::text from public.content_pack where level = 'A1'),
  '00000000-0000-4000-8000-0000000000d2', 'queda anotado quién lo guardó');

select lives_ok(
  $$ select public.save_pack_draft('A2', '{"schemaVersion": 2, "level": "A2", "units": [{"id": "u-a2", "level": "A2"}]}') $$,
  'un autor guarda el borrador de A2');
select cmp_ok((select version from public.content_pack where level = 'A2'), '>',
  (select version from public.content_pack where level = 'A1'),
  'el borrador de A2 toma una versión global mayor que la de A1');
select is((select count(*)::int from public.content_pack where status = 'draft'), 2,
  'cada nivel tiene su borrador');

select throws_ok(
  $$ select public.save_pack_draft('A2', '{"schemaVersion": 2, "level": "A1", "units": [{"id": "u-x", "level": "A1"}]}') $$,
  '22023', null, 'el nivel del contenido debe coincidir con el pedido');
select throws_ok(
  $$ select public.save_pack_draft('A2', '{"schemaVersion": 1, "level": "A2", "units": [{"id": "u-x", "level": "A2"}]}') $$,
  '22023', null, 'la schemaVersion del contenido debe ser 2');
select throws_ok(
  $$ select public.save_pack_draft('A2', '{"schemaVersion": 2, "level": "A2", "units": [{"id": "u-x", "level": "A1"}]}') $$,
  '22023', null, 'cada unidad debe ser del nivel del paquete');
select throws_ok(
  $$ select public.save_pack_draft('A2', '{"schemaVersion": 2, "level": "A2", "units": []}') $$,
  '22023', null, 'un paquete sin unidades no se guarda');
select throws_ok(
  $$ select public.save_pack_draft('Z9', '{"schemaVersion": 2, "level": "Z9", "units": [{"id": "u-x", "level": "Z9"}]}') $$,
  '22023', null, 'un nivel inventado no se guarda');
select throws_ok(
  $$ select public.save_pack_draft('A2', '[1]') $$, '22023', null, 'el contenido debe ser un objeto');
select throws_ok(
  $$ select public.save_pack_draft('A2', jsonb_build_object('schemaVersion', 2, 'level', 'A2',
       'units', jsonb_build_array(jsonb_build_object('id', 'u-x', 'level', 'A2')),
       'relleno', repeat('x', 2200000))) $$,
  '22023', null, 'un paquete de más de 2 MiB no se guarda');
select is((select content #>> '{units,0,id}' from public.content_pack where level = 'A2'), 'u-a2',
  'un guardado rechazado no toca el borrador');

select throws_ok(
  $$ select public.publish_pack('A1', (select version from public.content_pack where level = 'A1'), now()) $$,
  '42501', 'solo un publicador publica', 'un autor no publica');
select throws_ok(
  $$ update public.content_pack set status = 'published', published_at = now() $$,
  '42501', null, 'un autor no publica por la tabla');

select is(public.discard_pack_draft('A2'), true, 'un autor descarta el borrador de A2');
select is(public.discard_pack_draft('A2'), false, 'descartar sin borrador devuelve falso');
select is((select count(*)::int from public.content_pack where level = 'A1'), 1,
  'descartar A2 no toca A1');
select lives_ok(
  $$ select public.save_pack_draft('A2', '{"schemaVersion": 2, "level": "A2", "units": [{"id": "u-a2", "level": "A2"}]}') $$,
  'tras descartar, A2 tiene un borrador nuevo');

-- Estudiante otra vez: no ve borradores --------------------------------------------------------
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-0000000000d1', true);
select is((select count(*)::int from public.content_pack), 0, 'un estudiante no ve borradores');

-- Publicador ---------------------------------------------------------------------------------
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-0000000000d3', true);

select throws_ok(
  $$ select public.publish_pack('A1', (select version from public.content_pack where level = 'A1'),
       '2000-01-01'::timestamptz) $$,
  '40001', 'el borrador cambió desde que se revisó', 'no se publica un borrador que cambió tras revisarlo');
select throws_ok(
  $$ select public.publish_pack('A2', (select version from public.content_pack where level = 'A1'), now()) $$,
  'P0002', null, 'la versión debe ser la del borrador de ese nivel');

select lives_ok(
  $$ select public.publish_pack('A1', d.version, d.updated_at)
     from public.content_pack d where d.level = 'A1' and d.status = 'draft' $$,
  'un publicador publica A1');
select lives_ok(
  $$ select public.publish_pack('A2', d.version, d.updated_at)
     from public.content_pack d where d.level = 'A2' and d.status = 'draft' $$,
  'un publicador publica A2');
select is((select array_agg(l.level || ':' || (p.content #>> '{units,0,id}') order by l.level)
    from public.content_pack_latest l join public.content_pack p on p.id = l.pack_id),
  array['A1:u-a1-bis', 'A2:u-a2'], 'cada nivel apunta a su paquete publicado');

-- Re-publicar A1.
select lives_ok(
  $$ select public.save_pack_draft('A1', '{"schemaVersion": 2, "level": "A1", "units": [{"id": "u-a1-nueva", "level": "A1"}]}') $$,
  'un publicador guarda un segundo borrador de A1');
select cmp_ok((select version from public.content_pack where level = 'A1' and status = 'draft'), '>',
  (select version from public.content_pack where level = 'A2' and status = 'published'),
  'el segundo borrador de A1 toma una versión nueva, mayor que la de A2');
select lives_ok(
  $$ select public.publish_pack('A1', d.version, d.updated_at)
     from public.content_pack d where d.level = 'A1' and d.status = 'draft' $$,
  'un publicador vuelve a publicar A1');
select is((select array_agg(l.level || ':' || (p.content #>> '{units,0,id}') order by l.level)
    from public.content_pack_latest l join public.content_pack p on p.id = l.pack_id),
  array['A1:u-a1-nueva', 'A2:u-a2'], 'A1 apunta al nuevo y A2 no se mueve');
select is((select array_agg(status || ':' || (content #>> '{units,0,id}') order by version)
    from public.content_pack where level = 'A1'),
  array['published:u-a1-bis', 'published:u-a1-nueva'], 'la versión vieja de A1 sigue publicada y sin cambios');
select throws_ok(
  $$ select public.publish_pack('A1', (select max(version) from public.content_pack where level = 'A1'), now()) $$,
  'P0002', null, 'lo ya publicado no se publica otra vez');
select throws_ok(
  $$ update public.content_pack_latest set pack_id = pack_id $$,
  '42501', null, 'nadie mueve un puntero desde un cliente');

-- Queda un borrador abierto para ver qué lee quien no ha entrado.
select lives_ok(
  $$ select public.save_pack_draft('A2', '{"schemaVersion": 2, "level": "A2", "units": [{"id": "u-borrador", "level": "A2"}]}') $$,
  'queda un borrador abierto de A2');

-- Sin sesión: lee solo lo publicado -------------------------------------------------------------
set local role anon;
select set_config('request.jwt.claim.sub', '', true);
select is((select count(*)::int from public.content_pack where status = 'draft'), 0,
  'sin sesión no se ven borradores');
select is((select count(*)::int from public.content_pack), 3,
  'sin sesión se leen las tres versiones publicadas');
select is((select count(*)::int from public.content_pack_latest), 2,
  'sin sesión se leen los punteros de A1 y A2');

reset role;
select is((select coalesce(string_agg(schema_version || ':' || snapshot_id, ',' order by schema_version), '')
    from public.content_latest), current_setting('prueba.v1_antes'),
  'los punteros de la versión 1 no cambian');

select * from finish();
rollback;
