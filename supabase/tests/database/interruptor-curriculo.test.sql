-- Interruptor remoto «currículo nuevo» (AD-23). Se corre con `pnpm db:test`.
begin;
select plan(14);

insert into auth.users (id, instance_id, aud, role, email)
values
  ('00000000-0000-4000-8000-0000000000f1', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'anticipo@prueba.test'),
  ('00000000-0000-4000-8000-0000000000f2', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'otra@prueba.test');

select is((select enabled from public.feature_flags where key = 'curriculo_nuevo'), false,
  'la semilla deja el interruptor apagado');

insert into public.feature_flag_accounts (key, user_id)
select 'curriculo_nuevo', id from auth.users where email = 'anticipo@prueba.test';

-- Global apagado ------------------------------------------------------------------------------
select set_config('request.jwt.claim.sub', '', true);
set local role anon;
select is(public.feature_enabled('curriculo_nuevo'), false, 'sin sesión, apagado');

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-0000000000f2', true);
select is(public.feature_enabled('curriculo_nuevo'), false, 'una cuenta sin anticipo lo ve apagado');
select is(public.feature_enabled('no_existe'), false, 'una clave desconocida está apagada');

select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-0000000000f1', true);
select is(public.feature_enabled('curriculo_nuevo'), true, 'la cuenta con anticipo lo ve encendido');

-- Las tablas no se tocan desde un cliente --------------------------------------------------------
select throws_ok($$ select * from public.feature_flags $$, '42501', null,
  'authenticated no lee el valor global');
select throws_ok($$ select * from public.feature_flag_accounts $$, '42501', null,
  'authenticated no lee la lista de cuentas');
select throws_ok(
  $$ insert into public.feature_flags (key, enabled) values ('otro', true) $$, '42501', null,
  'authenticated no crea interruptores');
select throws_ok(
  $$ insert into public.feature_flag_accounts (key, user_id)
     values ('curriculo_nuevo', '00000000-0000-4000-8000-0000000000f2') $$, '42501', null,
  'authenticated no se agrega a la lista de cuentas');
select throws_ok($$ update public.feature_flags set enabled = true $$, '42501', null,
  'authenticated no enciende el interruptor');

select set_config('request.jwt.claim.sub', '', true);
set local role anon;
select throws_ok($$ select * from public.feature_flag_accounts $$, '42501', null,
  'anon no lee la lista de cuentas');

-- Global encendido ------------------------------------------------------------------------------
reset role;
update public.feature_flags set enabled = true where key = 'curriculo_nuevo';

select set_config('request.jwt.claim.sub', '', true);
set local role anon;
select is(public.feature_enabled('curriculo_nuevo'), true, 'encendido para todos: anónimo');

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-0000000000f2', true);
select is(public.feature_enabled('curriculo_nuevo'), true, 'encendido para todos: cuenta sin anticipo');
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-0000000000f1', true);
select is(public.feature_enabled('curriculo_nuevo'), true, 'encendido para todos: cuenta con anticipo');

select * from finish();
rollback;
