-- Presupuesto de IA en neuronas (épica examen de nivel, historia 4; AD-46, AD-50). Se corre con `pnpm db:test`.
-- En la transacción `now()` no avanza. Antes de cada cambio de rol se limpia la sesión.
begin;
select plan(59);

-- Uso, intentos y banco propios de la prueba: lo que dejaron otras corridas en la base local no cuenta.
delete from public.exam_attempts;
delete from public.exam_item_keys;
delete from public.exam_items;
delete from public.ai_usage;
-- Sin escucha ni habla: las cubren las pruebas escucha y habla.
update public.exam_settings set listen_count = 0, speak_count = 0;
-- Sin fondo del resumen: lo cubre la prueba resumen.
update public.ai_settings set summary_neurons = 0;

insert into auth.users (id, instance_id, aud, role, email)
values
  ('00000000-0000-4000-8000-00000000000a', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'a@prueba.test'),
  ('00000000-0000-4000-8000-00000000000b', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'b@prueba.test'),
  ('00000000-0000-4000-8000-00000000000c', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'c@prueba.test'),
  ('00000000-0000-4000-8000-00000000000d', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'd@prueba.test');

-- Lo que cuenta de los apartes de hoy: de una persona (Bogotá, sin el examen) y de un fondo (UTC).
create function pg_temp.persona(p_user uuid) returns integer language sql as $$
  select coalesce(sum(case when settled_at is null then greatest(held, used) else used end), 0)::integer
  from public.ai_usage where user_id = p_user and day_bogota = (now() at time zone 'America/Bogota')::date
    and use not in ('examen', 'calibrar')
$$;
create function pg_temp.fondo(p_exam boolean) returns integer language sql as $$
  select coalesce(sum(case when settled_at is null then greatest(held, used) else used end), 0)::integer
  from public.ai_usage where day_utc = (now() at time zone 'utc')::date
    and (use in ('examen', 'calibrar')) = p_exam
$$;
-- 300 tokens de entrada y 20 de salida: 13 neuronas (el uso del proveedor falso).
create function pg_temp.falso() returns jsonb language sql as $$
  select '{"input_tokens": 300, "output_tokens": 20}'::jsonb
$$;

-- Permisos ------------------------------------------------------------------------------------------------

select is((select count(*)::integer from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname like 'ai\_%'
      and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))),
  0, 'ninguna sesión ejecuta las funciones ai_%');
select is((select count(*)::integer from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname like 'ai\_%' and not has_function_privilege('service_role', p.oid, 'execute')),
  0, 'service_role las ejecuta todas');
select is((select count(*)::integer from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind = 'r' and c.relname in ('ai_usage', 'ai_settings')
      and c.relrowsecurity
      and not (has_table_privilege('anon', c.oid, 'select') or has_table_privilege('authenticated', c.oid, 'select')
        or has_table_privilege('authenticated', c.oid, 'insert') or has_table_privilege('authenticated', c.oid, 'update'))),
  2, 'ai_usage y ai_settings con RLS y sin acceso de clientes');

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-00000000000a', true);
select throws_ok($$ select public.ai_hold('00000000-0000-4000-8000-00000000000a', 'nova', '{}') $$, '42501', null,
  'una sesión no aparta');
select throws_ok($$ select * from public.ai_usage $$, '42501', null, 'ni lee el uso');
reset role;
select set_config('request.jwt.claim.sub', '', true);

-- Ajustes ---------------------------------------------------------------------------------------------------

select is((select budget_neurons || '/' || user_neurons || '/' || alert_percent from public.ai_settings), '9000/2500/80',
  'presupuesto 9.000, tope por persona 2.500 y aviso al 80 %');
select is((select ai_reserve || '/' || ai_hold_neurons from public.exam_settings), '4000/250',
  'reserva del examen 4.000 y 250 por intento');
select throws_ok($$ insert into public.ai_settings (singleton, budget_neurons, user_neurons, alert_percent,
    input_per_million, output_per_million, whisper_per_minute) values (false, 1, 1, 1, 1, 1, 1) $$, '23514', null,
  'ai_settings tiene una sola fila');

-- Neuronas --------------------------------------------------------------------------------------------------

select is(public.ai_neurons(pg_temp.falso()), 13, '300 de entrada y 20 de salida: 13 neuronas');
select is(public.ai_neurons('{"audio_seconds": 60}'), 47, 'un minuto de Whisper: 47 neuronas');
select is(public.ai_neurons('{}'), 0, 'sin uso: 0');
select throws_ok($$ select public.ai_neurons('{"input_tokens": -1}') $$, '22023', null, 'un uso negativo es un error');
select throws_ok($$ select public.ai_neurons('{"input_tokens": "x"}') $$, '22023', null, 'uno que no es número también');

-- Turno de Nova: apartar y ajustar ---------------------------------------------------------------------------

set local role service_role;
select set_config('test.h1', public.ai_hold('00000000-0000-4000-8000-00000000000a', 'nova',
  '{"input_tokens": 1000, "output_tokens": 150}') ->> 'hold_id', true);
reset role;
select isnt(current_setting('test.h1'), null, 'con cuota libre aparta');
select is((select held || '/' || used || '/' || (settled_at is null) from public.ai_usage where id = current_setting('test.h1')::uuid),
  '58/0/true', 'aparta el máximo estimado (58) sin usar nada');
select is(pg_temp.persona('00000000-0000-4000-8000-00000000000a'), 58, 'el aparte abierto cuenta entero');
select is(public.ai_settle('00000000-0000-4000-8000-00000000000a', current_setting('test.h1')::uuid, pg_temp.falso()),
  '{"settled": true, "remaining": 35}'::jsonb, 'ajusta a lo real: floor((2500 - 13) / 70) = 35 turnos');
select is(pg_temp.persona('00000000-0000-4000-8000-00000000000a'), 13, 'ajustado, cuenta solo lo usado');
select is(public.ai_settle('00000000-0000-4000-8000-00000000000a', current_setting('test.h1')::uuid, pg_temp.falso()),
  '{"settled": false, "remaining": 35}'::jsonb, 'ajustar dos veces no descuenta dos veces');
select is(public.ai_settle('00000000-0000-4000-8000-00000000000b', current_setting('test.h1')::uuid, '{"input_tokens": 99999}'),
  '{"settled": false, "remaining": 35}'::jsonb, 'un aparte ajeno no se ajusta');
select is(pg_temp.persona('00000000-0000-4000-8000-00000000000a'), 13, 'y nada cambió');

-- Proveedor que falla: ajusta a 0.
select set_config('test.h2', public.ai_hold('00000000-0000-4000-8000-00000000000a', 'nova',
  '{"input_tokens": 1000, "output_tokens": 150}') ->> 'hold_id', true);
select is(public.ai_settle('00000000-0000-4000-8000-00000000000a', current_setting('test.h2')::uuid, '{}'),
  '{"settled": true, "remaining": 35}'::jsonb, 'si el proveedor falla se ajusta a 0');

-- La función muere entre apartar y ajustar: el aparte cuenta entero todo su día.
select set_config('test.h3', public.ai_hold('00000000-0000-4000-8000-00000000000a', 'nova',
  '{"input_tokens": 1000, "output_tokens": 150}') ->> 'hold_id', true);
select is(pg_temp.persona('00000000-0000-4000-8000-00000000000a'), 13 + 58, 'un aparte sin ajustar sigue contando');
select is(public.ai_user_remaining('00000000-0000-4000-8000-00000000000a'), (2500 - 71) / 70,
  'y descuenta de los turnos que quedan');

-- Tope por persona ------------------------------------------------------------------------------------------

-- A lleva 71; con tope 150 cabe un aparte de 58 (129) pero no otro (187): de dos apartes seguidos pasa uno.
update public.ai_settings set user_neurons = 150;
select is(public.ai_hold('00000000-0000-4000-8000-00000000000a', 'nova', '{"input_tokens": 1000, "output_tokens": 150}') ->> 'ok',
  'true', 'el primero de dos apartes cabe');
select is(public.ai_hold('00000000-0000-4000-8000-00000000000a', 'nova', '{"input_tokens": 1000, "output_tokens": 150}'),
  '{"ok": false, "reason": "user"}'::jsonb, 'el segundo no: 429 user');
select is((select count(*)::integer from public.ai_usage where user_id = '00000000-0000-4000-8000-00000000000a'), 4,
  'y no se aparta nada');
select is(public.ai_user_remaining('00000000-0000-4000-8000-00000000000a'), 0, 'sin cuota quedan 0 turnos, nunca negativo');
select ok(pg_get_functiondef('public.ai_take(uuid, text, integer)'::regprocedure)
    ~ $re$pg_advisory_xact_lock\(hashtextextended\('ai_usage', 0\)\)$re$,
  'todos los apartes pasan por un solo candado (dos simultáneos no pasan los dos)');
select is(public.ai_hold('00000000-0000-4000-8000-00000000000b', 'nova', pg_temp.falso()) ->> 'ok', 'true',
  'el tope es por persona: B sí aparta');
update public.ai_settings set user_neurons = 2500;

-- Dos fondos -------------------------------------------------------------------------------------------------

-- Resto = 9.000 − 4.000 = 5.000. Lo de hoy fuera del examen es 13 + 0 + 58 + 58 + 13 = 142.
select is(pg_temp.fondo(false), 142, 'el resto lleva 142');
update public.ai_settings set budget_neurons = 4000 + 142 + 100;
select is(public.ai_hold('00000000-0000-4000-8000-00000000000b', 'nova', '{"input_tokens": 4000}'),
  '{"ok": false, "reason": "global"}'::jsonb, 'resto sin cupo (142 + 107 > 100 + 142): 429 global');
select is(pg_temp.fondo(false), 142, 'sin apartar nada');
select is(public.ai_take('00000000-0000-4000-8000-00000000000c', 'examen', 250) ->> 'ok', 'true',
  'el examen no toma del resto: con el resto agotado aparta de la reserva');
select is(public.ai_hold('00000000-0000-4000-8000-00000000000b', 'nova', '{"input_tokens": 3000}') ->> 'ok', 'true',
  'y lo apartado del examen no le quita cupo al resto (81 ≤ 100)');
update public.ai_settings set budget_neurons = 9000;
update public.exam_settings set ai_reserve = 250 + 249;
select is(public.ai_take('00000000-0000-4000-8000-00000000000d', 'examen', 250),
  '{"ok": false, "reason": "quota"}'::jsonb, 'reserva sin cupo para otros 250: quota');
select is(public.ai_hold('00000000-0000-4000-8000-00000000000d', 'nova', pg_temp.falso()) ->> 'ok', 'true',
  'y el resto no le presta al examen ni se frena por él');
update public.exam_settings set ai_reserve = 4000;

-- Cargos del examen: libera lo no usado o queda lo cobrado si pasó de 250.
select set_config('test.e1', public.ai_take('00000000-0000-4000-8000-00000000000d', 'examen', 250) ->> 'hold_id', true);
select is(public.ai_charge(current_setting('test.e1')::uuid, '{"input_tokens": 10000, "output_tokens": 100}'), 288,
  'un cargo de 288');
select is(public.ai_charge(current_setting('test.e1')::uuid, '{"audio_seconds": 60}'), 335, 'los cargos se suman');
select is((public.ai_settle('00000000-0000-4000-8000-00000000000d', current_setting('test.e1')::uuid, '{}') ->> 'settled'),
  'true', 'ajustar el aparte del examen');
select is((select used from public.ai_usage where id = current_setting('test.e1')::uuid), 335,
  'con cargos de más de 250 queda lo cobrado');

-- Medianoche entre apartar y ajustar ---------------------------------------------------------------------------

select set_config('test.n1', public.ai_hold('00000000-0000-4000-8000-00000000000b', 'nova',
  '{"input_tokens": 1000, "output_tokens": 150}') ->> 'hold_id', true);
update public.ai_usage set day_utc = day_utc - 1, day_bogota = day_bogota - 1 where id = current_setting('test.n1')::uuid;
select set_config('test.b_hoy', pg_temp.persona('00000000-0000-4000-8000-00000000000b')::text, true);
select is(public.ai_settle('00000000-0000-4000-8000-00000000000b', current_setting('test.n1')::uuid, pg_temp.falso()) ->> 'settled',
  'true', 'un aparte de ayer se ajusta hoy');
select is((select (day_utc = (now() at time zone 'utc')::date - 1) and used = 13 from public.ai_usage
    where id = current_setting('test.n1')::uuid), true, 'en la fila de su día');
select is(pg_temp.persona('00000000-0000-4000-8000-00000000000b')::text, current_setting('test.b_hoy'),
  'sin tocar lo de hoy');

-- Aviso del 80 % ---------------------------------------------------------------------------------------------

select is((public.ai_budget_status() ->> 'total')::integer, pg_temp.fondo(false) + pg_temp.fondo(true),
  'el estado del día suma lo usado y lo apartado de todos');
update public.ai_settings set budget_neurons = ceil((pg_temp.fondo(false) + pg_temp.fondo(true)) / 0.8)::integer + 1;
select is(public.ai_budget_status() ->> 'alert', 'false', 'por debajo del 80 % no avisa');
update public.ai_settings set budget_neurons = floor((pg_temp.fondo(false) + pg_temp.fondo(true)) / 0.8)::integer;
select is(public.ai_budget_status() ->> 'alert', 'true', 'al llegar al 80 % avisa');
update public.ai_settings set alert_percent = 100;
select is(public.ai_budget_status() ->> 'alert', 'false', 'el umbral se cambia por SQL');
update public.ai_settings set budget_neurons = 9000, alert_percent = 80;
select is(public.ai_budget_status((now() at time zone 'utc')::date - 1) ->> 'total', '13', 'y se lee por día UTC');

-- Examen: apartar al empezar ---------------------------------------------------------------------------------

-- C tiene el interruptor; banco A1 de 1 lectura y 1 escritura.
insert into public.feature_flag_accounts (key, user_id) values ('curriculo_nuevo', '00000000-0000-4000-8000-00000000000c');
-- Simulacro aprobado (historia 8): sin él, el examen no se empieza. `p_cuando` para que quede después de un reinicio.
create function pg_temp.simulacro(p_user uuid, p_cuando timestamptz default now()) returns uuid language sql as $$
  select public.insert_server_event(p_user, 'server.mock_passed@1',
    jsonb_build_object('attempt_id', gen_random_uuid(), 'level', 'A1'), p_cuando)
$$;
select pg_temp.simulacro(u) from unnest(array['00000000-0000-4000-8000-00000000000c']::uuid[]) u;
with i as (
  insert into public.exam_items (item_key, version, level, skill, kind, prompt, options)
  values ('t-read-1', 1, 'A1', 'read', 'examen', '{"question": "¿?"}', '[{"id": "a", "text": "a"}, {"id": "b", "text": "b"}]')
  returning id
)
insert into public.exam_item_keys (item_id, correct_option) select id, 'a' from i;
insert into public.exam_items (item_key, version, level, skill, kind, prompt)
values ('t-write-1', 1, 'A1', 'write', 'examen', '{"question": "Write"}');
-- Escritura A1 calibrada con el modelo «m» y la versión «v» (historia 5): 10 de 10 en banda.
insert into public.exam_calibration (run_id, level, skill, model, prompt_version, slot, item_key, answer, marks,
  reference_score, ai_score, closed_at)
select '00000000-0000-4000-8000-0000000000f1', 'A1', 'write', 'm', 'v', n, 't-write-1', 'texto', 's t n s s', 85, 80, now()
from generate_series(1, 10) n;
delete from public.ai_usage where user_id = '00000000-0000-4000-8000-00000000000c';

-- Solo lectura: no aparta.
update public.exam_settings set read_count = 1, write_count = 0;
select set_config('test.x1', public.exam_start('00000000-0000-4000-8000-00000000000c') ->> 'attempt_id', true);
select is((select ai_hold_id from public.exam_attempts where id = current_setting('test.x1')::uuid), null,
  'un examen solo de lectura no aparta');
select is((select count(*)::integer from public.ai_usage where user_id = '00000000-0000-4000-8000-00000000000c'), 0,
  'ni deja uso');
delete from public.exam_attempts where id = current_setting('test.x1')::uuid;

-- Con escritura y la reserva agotada: quota, sin guardar nada.
update public.exam_settings set write_count = 1, ai_reserve = pg_temp.fondo(true) + 249;
select is(public.exam_start('00000000-0000-4000-8000-00000000000c', 'examen', '{"write": {"model": "m", "version": "v"}}'), '{"error": "quota"}'::jsonb,
  'reserva agotada: quota');
select is((select count(*)::integer from public.exam_attempts where user_id = '00000000-0000-4000-8000-00000000000c'), 0,
  'sin intento');
select is((select count(*)::integer from public.ai_usage where user_id = '00000000-0000-4000-8000-00000000000c'), 0,
  'ni aparte');

-- Con cupo: aparta 250 y lo liga al intento.
update public.exam_settings set ai_reserve = 4000;
select set_config('test.x2', public.exam_start('00000000-0000-4000-8000-00000000000c', 'examen',
  '{"write": {"model": "m", "version": "v"}}') ->> 'attempt_id', true);
select is((select u.held || '/' || u.use from public.exam_attempts a join public.ai_usage u on u.id = a.ai_hold_id
    where a.id = current_setting('test.x2')::uuid), '250/examen', 'aparta 250 de la reserva ligados al intento');

-- Al finalizar libera lo no usado. Solo se envía desde la última sección (escritura).
update public.exam_attempts set section = 'write' where id = current_setting('test.x2')::uuid;
select public.exam_submit('00000000-0000-4000-8000-00000000000c', current_setting('test.x2')::uuid);
select set_config('test.lx2', public.exam_claim(current_setting('test.x2')::uuid) ->> 'lease', true);
-- La escritura se califica y se cobra al aparte del intento.
select public.exam_grade_answer(current_setting('test.x2')::uuid, 2, 0, '{}', '{"input_tokens": 1000, "output_tokens": 200}',
  current_setting('test.lx2')::uuid);
select is(public.exam_finalize(current_setting('test.x2')::uuid, '{"read": 0, "write": 0, "listen": null, "speak": null, "total": 0}',
    false, current_setting('test.lx2')::uuid) ->> 'ok', 'true', 'finaliza');
select is((select u.used || '/' || (u.settled_at is not null) from public.exam_attempts a
    join public.ai_usage u on u.id = a.ai_hold_id where a.id = current_setting('test.x2')::uuid),
  '68/true', 'el aparte queda en sus cargos (68) y libera el resto');

-- Limpieza y cuentas borradas -----------------------------------------------------------------------------

insert into public.ai_usage (user_id, use, day_utc, day_bogota, held, used, settled_at)
values ('00000000-0000-4000-8000-00000000000b', 'nova', current_date - 40, current_date - 40, 10, 10, now());
select public.ai_hold('00000000-0000-4000-8000-00000000000b', 'nova', '{}');
select is((select count(*)::integer from public.ai_usage where day_utc < (now() at time zone 'utc')::date - 30), 0,
  'apartar borra lo de hace más de un mes');
delete from auth.users where id = '00000000-0000-4000-8000-00000000000a';
select is((select count(*)::integer from public.ai_usage where user_id = '00000000-0000-4000-8000-00000000000a'), 0,
  'borrar la cuenta borra su uso');

select * from finish();
rollback;
