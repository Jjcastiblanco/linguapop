-- Aviso del resumen de un clip (épica práctica de habilidades, historia 7). Se corre con `pnpm db:test`.
begin;
select plan(24);

insert into auth.users (id, instance_id, aud, role, email)
values
  ('00000000-0000-4000-8000-00000000000a', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'a@prueba.test'),
  ('00000000-0000-4000-8000-00000000000b', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'b@prueba.test');

-- Sin sesión ---------------------------------------------------------------------------------
set local role anon;
select throws_ok($$ select * from public.summary_consents $$, '42501', null, 'sin sesión no se lee la tabla');
select throws_ok($$ select public.my_summary_consent() $$, '42501', null, 'ni se pregunta');
select throws_ok($$ select public.accept_summary_consent(1) $$, '42501', null, 'ni se acepta');
select throws_ok($$ select public.withdraw_summary_consent() $$, '42501', null, 'ni se retira');
select throws_ok(
  $$ select public.summary_consent_of('00000000-0000-4000-8000-00000000000a') $$, '42501', null, 'ni se mira el de otra cuenta');

reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub', '', true);
select throws_ok($$ select public.accept_summary_consent(1) $$, '28000', null, 'con una sesión vacía no se acepta');
select throws_ok($$ select public.withdraw_summary_consent() $$, '28000', null, 'ni se retira');

-- A acepta -----------------------------------------------------------------------------------
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-00000000000a', true);
select throws_ok($$ select * from public.summary_consents $$, '42501', null, 'con sesión tampoco se lee la tabla');
select throws_ok(
  $$ insert into public.summary_consents (user_id, version) values ('00000000-0000-4000-8000-00000000000a', 1) $$,
  '42501', null, 'ni se escribe directo');
select throws_ok(
  $$ select public.summary_consent_of('00000000-0000-4000-8000-00000000000b') $$, '42501', null, 'ni se mira el de otra cuenta');
select is(public.my_summary_consent(), null, 'al empezar no hay nada aceptado');
select throws_ok($$ select public.accept_summary_consent(0) $$, '23514', null, 'una versión que no existe no vale');
select throws_ok($$ select public.accept_summary_consent(null) $$, '23502', null, 'ni una vacía');
select lives_ok($$ select public.accept_summary_consent(2) $$, 'A acepta la versión 2');
select is(public.my_summary_consent(), 2, 'y queda aceptada');

-- Aceptar otra vez no cambia la fecha; una app vieja no rebaja la versión.
reset role;
update public.summary_consents set accepted_at = '2026-01-01' where user_id = '00000000-0000-4000-8000-00000000000a';
set local role authenticated;
select public.accept_summary_consent(2);
select public.accept_summary_consent(1);
reset role;
select is(
  (select row(version, accepted_at)::text from public.summary_consents where user_id = '00000000-0000-4000-8000-00000000000a'),
  row(2, '2026-01-01'::timestamptz)::text, 'repetir no cambia la fecha ni rebaja la versión');

-- Un aviso más nuevo sí se guarda, con su fecha.
set local role authenticated;
select public.accept_summary_consent(3);
reset role;
select is(
  (select row(version, accepted_at)::text from public.summary_consents where user_id = '00000000-0000-4000-8000-00000000000a'),
  row(3, now())::text, 'aceptar un aviso más nuevo guarda la versión y la fecha');

-- A lo retira ----------------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-00000000000b', true);
select public.accept_summary_consent(1);
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-00000000000a', true);
select public.withdraw_summary_consent();
select is(public.my_summary_consent(), null, 'retirado deja de estar vigente');

reset role;
select isnt(
  (select withdrawn_at from public.summary_consents where user_id = '00000000-0000-4000-8000-00000000000a'), null,
  'y queda la fecha de retiro');
set local role service_role;
select is(public.summary_consent_of('00000000-0000-4000-8000-00000000000a'), null, 'la función tampoco lo ve vigente');
select is(public.summary_consent_of('00000000-0000-4000-8000-00000000000b'), 1, 'y el de B sigue');

reset role;
set local role authenticated;
select public.accept_summary_consent(1);
select is(public.my_summary_consent(), 1, 'tras retirarlo se puede aceptar de nuevo');

-- Borrar la cuenta ------------------------------------------------------------------------------
select public.delete_my_account();
reset role;
select is(
  (select count(*)::int from public.summary_consents where user_id = '00000000-0000-4000-8000-00000000000a'), 0,
  'al borrar la cuenta no queda el consentimiento');
select is(
  (select count(*)::int from public.summary_consents where user_id = '00000000-0000-4000-8000-00000000000b'), 1, 'y el de B sigue');

select * from finish();
rollback;
