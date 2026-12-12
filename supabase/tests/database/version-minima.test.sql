-- Versión mínima de la app (AD-36). Se corre con `pnpm db:test`.
begin;
select plan(11);

insert into auth.users (id, instance_id, aud, role, email)
values
  ('00000000-0000-4000-8000-0000000000f3', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'version@prueba.test');

select is((select min_client_version from public.app_settings), 1,
  'la semilla deja la mínima en 1 (no bloquea a nadie)');
select throws_ok($$ insert into public.app_settings (id, min_client_version) values (false, 3) $$,
  '23514', null, 'la tabla tiene una sola fila');

-- Ambos roles leen la mínima por la función ---------------------------------------------------
select set_config('request.jwt.claim.sub', '', true);
set local role anon;
select is(public.min_client_version(), 1, 'sin sesión se lee la mínima');

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-0000000000f3', true);
select is(public.min_client_version(), 1, 'con sesión se lee la mínima');

-- La tabla no se toca desde un cliente ---------------------------------------------------------
select throws_ok($$ select * from public.app_settings $$, '42501', null,
  'authenticated no lee la tabla');
select throws_ok($$ insert into public.app_settings (min_client_version) values (5) $$,
  '42501', null, 'authenticated no inserta');
select throws_ok($$ update public.app_settings set min_client_version = 1 $$, '42501', null,
  'authenticated no cambia la mínima');

select set_config('request.jwt.claim.sub', '', true);
set local role anon;
select throws_ok($$ select * from public.app_settings $$, '42501', null, 'anon no lee la tabla');
select throws_ok($$ insert into public.app_settings (min_client_version) values (5) $$,
  '42501', null, 'anon no inserta');
select throws_ok($$ update public.app_settings set min_client_version = 1 $$, '42501', null,
  'anon no cambia la mínima');

-- Quien administra la sube y la app la ve ------------------------------------------------------
reset role;
update public.app_settings set min_client_version = 2;
set local role anon;
select is(public.min_client_version(), 2, 'la mínima nueva se ve enseguida');

select * from finish();
rollback;
