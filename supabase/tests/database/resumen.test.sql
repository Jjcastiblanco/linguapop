-- Cuota del resumen de un clip, aparte de Nova y del examen (historia 7). Se corre con `pnpm db:test`.
begin;
select plan(17);

delete from public.ai_usage;
insert into auth.users (id, instance_id, aud, role, email)
values
  ('00000000-0000-4000-8000-00000000000a', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'a@prueba.test'),
  ('00000000-0000-4000-8000-00000000000b', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'b@prueba.test'),
  ('00000000-0000-4000-8000-00000000000c', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'c@prueba.test');

create function pg_temp.tomar(p_user text, p_use text, p_n integer) returns jsonb language sql as $$
  select public.ai_take(('00000000-0000-4000-8000-00000000000' || p_user)::uuid, p_use, p_n)
$$;

select is((select summary_user_neurons || '/' || summary_neurons from public.ai_settings), '300/1000',
  '300 por persona y 1.000 globales');
select throws_ok($$ insert into public.ai_usage (user_id, use, day_utc, day_bogota, held)
  values ('00000000-0000-4000-8000-00000000000a', 'otro', current_date, current_date, 1) $$, '23514', null,
  'un uso desconocido no vale');

-- Tope por persona, aparte del de Nova.
select is(pg_temp.tomar('a', 'resumen', 200) ->> 'ok', 'true', 'A aparta 200');
select is(pg_temp.tomar('a', 'resumen', 101), '{"ok": false, "reason": "user"}'::jsonb, 'otros 101 pasan de 300');
select is(pg_temp.tomar('a', 'resumen', 100) ->> 'ok', 'true', '100 justos sí caben');
select is(public.ai_user_remaining('00000000-0000-4000-8000-00000000000a'), 2500 / 70,
  'el resumen no gasta turnos de Nova');
select is(pg_temp.tomar('a', 'nova', 2500) ->> 'ok', 'true', 'con el resumen agotado Nova conserva todo su tope');
select is(pg_temp.tomar('b', 'nova', 1000) ->> 'ok', 'true', 'B habla con Nova');
select is(pg_temp.tomar('b', 'resumen', 300) ->> 'ok', 'true', 'y eso no gasta su resumen');

-- Fondos: Nova tiene 9.000 - 4.000 - 1.000 = 4.000 y lleva 3.500; el resumen lleva 600.
select is(pg_temp.tomar('c', 'nova', 501), '{"ok": false, "reason": "global"}'::jsonb, 'Nova no toma del resumen');
select is(pg_temp.tomar('c', 'nova', 500) ->> 'ok', 'true', 'pero sí todo lo suyo');
update public.ai_settings set summary_user_neurons = 2000;
select is(pg_temp.tomar('c', 'resumen', 401), '{"ok": false, "reason": "global"}'::jsonb,
  'el resumen no pasa de 1.000 globales');
select is(pg_temp.tomar('c', 'resumen', 400) ->> 'ok', 'true', 'y llega justo a ellos');
select is(pg_temp.tomar('c', 'examen', 4000) ->> 'ok', 'true', 'el examen conserva su reserva entera');

-- Con un presupuesto chico el fondo del resumen no pasa de lo que deja el examen.
delete from public.ai_usage;
update public.ai_settings set budget_neurons = 4500;
select is(pg_temp.tomar('a', 'resumen', 501), '{"ok": false, "reason": "global"}'::jsonb,
  'el resumen no toca la reserva del examen');
select is(pg_temp.tomar('a', 'nova', 1), '{"ok": false, "reason": "global"}'::jsonb, 'y Nova no presta');

-- Un ajuste libera lo que no se usó.
select set_config('test.r', pg_temp.tomar('a', 'resumen', 500) ->> 'hold_id', true);
select public.ai_settle('00000000-0000-4000-8000-00000000000a', current_setting('test.r')::uuid, '{}');
select is(pg_temp.tomar('b', 'resumen', 500) ->> 'ok', 'true', 'sin respuesta de la IA no se cobra');

select * from finish();
rollback;
