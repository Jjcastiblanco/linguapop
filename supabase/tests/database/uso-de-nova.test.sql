-- Uso de Nova con IA (épica 14, historia 14.2). Se corre con `pnpm db:test`.
begin;
select plan(21);

insert into auth.users (id, instance_id, aud, role, email)
values
  ('00000000-0000-4000-8000-00000000000a', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'a@prueba.test'),
  ('00000000-0000-4000-8000-00000000000b', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'b@prueba.test');

-- Solo el servidor -------------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-00000000000a', true);
select throws_ok($$ select public.nova_consume_turn('00000000-0000-4000-8000-00000000000a') $$, '42501', null,
  'una sesión no puede consumir turnos');
select throws_ok($$ select public.nova_refund_turn('00000000-0000-4000-8000-00000000000a') $$, '42501', null,
  'ni devolverlos');
select throws_ok($$ select * from public.nova_usage $$, '42501', null, 'ni leer el uso por persona');
select throws_ok($$ select * from public.nova_usage_global $$, '42501', null, 'ni el uso global');
reset role;

set local role anon;
select throws_ok($$ select public.nova_consume_turn('00000000-0000-4000-8000-00000000000a') $$, '42501', null,
  'sin sesión tampoco consume');
select throws_ok($$ select public.nova_refund_turn('00000000-0000-4000-8000-00000000000a') $$, '42501', null,
  'ni devuelve');
select throws_ok($$ select * from public.nova_usage $$, '42501', null, 'ni lee el uso');
select throws_ok($$ select * from public.nova_usage_global $$, '42501', null, 'ni el uso global');
reset role;

-- Tope por persona ------------------------------------------------------------------------------
set local role service_role;
select is(public.nova_consume_turn('00000000-0000-4000-8000-00000000000a'), '{"ok": true, "remaining": 19}'::jsonb,
  'el primer turno deja 19');
select is(
  (select count(*)::int from generate_series(2, 20) as n
   where public.nova_consume_turn('00000000-0000-4000-8000-00000000000a') ->> 'ok' = 'true'),
  19, 'los turnos 2 a 20 pasan');
select is(public.nova_consume_turn('00000000-0000-4000-8000-00000000000a'), '{"ok": false, "reason": "user"}'::jsonb,
  'el turno 21 se rechaza por la persona');
reset role;
select is((select turns from public.nova_usage where user_id = '00000000-0000-4000-8000-00000000000a'), 20,
  'el rechazo no cuenta');
select is((select turns from public.nova_usage_global), 20, 'el global cuenta solo los aceptados');

-- Devolución ------------------------------------------------------------------------------------
set local role service_role;
select lives_ok($$ select public.nova_refund_turn('00000000-0000-4000-8000-00000000000a') $$, 'devolver un turno');
select is(public.nova_consume_turn('00000000-0000-4000-8000-00000000000a'), '{"ok": true, "remaining": 0}'::jsonb,
  'el turno devuelto se puede usar otra vez');
-- Devolver sin turnos de hoy no deja contadores negativos ni toca el global.
select lives_ok($$ select public.nova_refund_turn('00000000-0000-4000-8000-00000000000b') $$,
  'devolver sin turnos no falla');
reset role;
select is((select turns from public.nova_usage_global), 20, 'ni toca el global');

-- Tope global -----------------------------------------------------------------------------------
update public.nova_usage_global set turns = 300;
set local role service_role;
select is(public.nova_consume_turn('00000000-0000-4000-8000-00000000000b'), '{"ok": false, "reason": "global"}'::jsonb,
  'con 300 turnos globales hoy se rechaza por el tope global');
reset role;
select is(
  (select coalesce(sum(turns), 0)::int from public.nova_usage where user_id = '00000000-0000-4000-8000-00000000000b'), 0,
  'y el turno de la persona no cuenta');

-- Borrar la cuenta borra su uso -----------------------------------------------------------------
delete from auth.users where id = '00000000-0000-4000-8000-00000000000a';
select is((select count(*)::int from public.nova_usage where user_id = '00000000-0000-4000-8000-00000000000a'), 0,
  'borrar la cuenta borra su uso');

-- Los días pasados se limpian al consumir -------------------------------------------------------
insert into public.nova_usage (user_id, day, turns)
values ('00000000-0000-4000-8000-00000000000b', current_date - 3, 5);
update public.nova_usage_global set turns = 0;
set local role service_role;
select public.nova_consume_turn('00000000-0000-4000-8000-00000000000b');
reset role;
select is((select count(*)::int from public.nova_usage where user_id = '00000000-0000-4000-8000-00000000000b'), 1,
  'solo queda el día de hoy');

select * from finish();
rollback;
