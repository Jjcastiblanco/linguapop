-- Funciones recreadas enteras en migraciones posteriores (épica 8, historia 8.6). Se corre con `pnpm db:test`.
-- `create or replace` reemplaza el cuerpo completo: si una migración nueva copia una versión vieja, se pierde
-- en silencio lo que añadió otra. Cada aserción exige, en la versión vigente, la marca de lo que añadió una
-- migración (nombrada en la descripción). Al recrear una de estas funciones, conservar todas las marcas o
-- cambiar la aserción a conciencia. El comportamiento lo prueban tope-de-xp, tope-de-eventos, freno-global,
-- cohortes, liga-mas-barata y retencion.
begin;
select plan(12);

-- Por firma exacta (como retencion.test.sql): si cambia la firma, falla en vez de leer otra sobrecarga.
create function pg_temp.cuerpo(p_funcion regprocedure) returns text
  language sql
as $$
  select pg_get_functiondef(p_funcion)
$$;

-- progress_events_validate ----------------------------------------------------------------------------
select ok(pg_temp.cuerpo('public.progress_events_validate()') ~ 'max_xp_event constant integer := 250',
  '20261104 tope_de_xp: tope de XP por evento');
select ok(pg_temp.cuerpo('public.progress_events_validate()') ~ 'max_xp_day constant integer := 3000',
  '20261104 tope_de_xp: tope de XP diario');
select ok(pg_temp.cuerpo('public.progress_events_validate()') ~ 'max_events_day constant integer := 5000',
  '20261104 tope_de_xp: tope de eventos diario');
select ok(pg_temp.cuerpo('public.progress_events_validate()') ~ 'max_events_total constant integer := 20000',
  '20261113 tope_de_eventos_almacenados: tope de eventos guardados por cuenta');
select ok(pg_temp.cuerpo('public.progress_events_validate()') ~ $re$'demasiados eventos guardados' using errcode = 'PT429'$re$,
  '20261113 tope_de_eventos_almacenados: rechazo 429 al pasar el tope');
select ok(pg_temp.cuerpo('public.progress_events_validate()') ~ $re$pg_total_relation_size\('public\.progress_events'\)$re$,
  '20261116 freno_global_de_eventos: freno por el peso de la tabla');
select ok(pg_temp.cuerpo('public.progress_events_validate()') ~ 'linguapop\.max_events_bytes',
  '20261116 freno_global_de_eventos: límite sustituible para las pruebas');

-- league_open -----------------------------------------------------------------------------------------
select ok(pg_temp.cuerpo('public.league_open(uuid, timestamptz)') ~ 'max_members constant integer := 30'
    and pg_temp.cuerpo('public.league_open(uuid, timestamptz)') ~ 'generate_series\(0, max_members - 2\)',
  '20261105 cohortes_y_bots: cohortes de 30 que se abren llenas de bots');
select ok(pg_temp.cuerpo('public.league_open(uuid, timestamptz)') ~ 'c\.people < 30',
  '20261112 liga_mas_barata: cohorte libre por el contador de personas, no por un count');
-- 20261105 ya tomaba el candado de la cohorte en dos sitios; 20261112 añadió el de antes de dar de alta.
select is((select count(*)::integer from regexp_matches(pg_temp.cuerpo('public.league_open(uuid, timestamptz)'),
    $re$pg_advisory_xact_lock\(hashtextextended\('league-cohort:'$re$, 'g')), 3,
  '20261112 liga_mas_barata: tres candados de cohorte (el nuevo, antes de dar de alta)');

-- purge_old_data --------------------------------------------------------------------------------------
select ok(pg_temp.cuerpo('public.purge_old_data()') ~ 'league_weeks constant integer := 8'
    and pg_temp.cuerpo('public.purge_old_data()') ~ 'rejected_days constant integer := 30',
  '20261111 retencion_de_datos: liga de 8 semanas y rechazados de 30 días');
select ok(pg_temp.cuerpo('public.purge_old_data()') ~ 'perform public\.purge_realtime_messages\(realtime_days\)',
  '20261112 liga_mas_barata: también limpia los mensajes de Realtime');

select * from finish();
rollback;
