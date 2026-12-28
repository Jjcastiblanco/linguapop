-- Funciones recreadas enteras en migraciones posteriores (épica 8, historia 8.6). Se corre con `pnpm db:test`.
-- `create or replace` reemplaza el cuerpo completo: si una migración nueva copia una versión vieja, se pierde
-- en silencio lo que añadió otra. Cada aserción exige, en la versión vigente, la marca de lo que añadió una
-- migración (nombrada en la descripción). Al recrear una de estas funciones, conservar todas las marcas o
-- cambiar la aserción a conciencia. El comportamiento lo prueban tope-de-xp, tope-de-eventos, freno-global,
-- cohortes, liga-mas-barata, retencion, eventos-del-servidor, reiniciar-progreso, examen-de-nivel, ai-usage,
-- escritura-con-ia, escucha, habla, plazo-por-seccion, simulacro, apelacion y resumen.
begin;
select plan(57);

-- Por firma exacta (como retencion.test.sql): si cambia la firma, falla en vez de leer otra sobrecarga.
create function pg_temp.cuerpo(p_funcion regprocedure) returns text
  language sql
as $$
  select pg_get_functiondef(p_funcion)
$$;

-- progress_events_validate: despachador (AD-34) -------------------------------------------------------
-- Cada épica agrega su validador por tema con una línea; si una migración recrea el despachador sin alguna,
-- ese tema deja de validarse en silencio.
select ok(pg_temp.cuerpo('public.progress_events_validate()') ~ 'new := public\.progress_events_validate_server\(new\)',
  '20261210 eventos_del_servidor: el despachador llama al validador de eventos del servidor');
select ok(pg_temp.cuerpo('public.progress_events_validate()') ~ 'new := public\.progress_events_validate_epoch\(new\)',
  '20261210 eventos_del_servidor: el despachador llama al validador de época');
select ok(pg_temp.cuerpo('public.progress_events_validate()') ~ 'new := public\.progress_events_validate_limits\(new\)',
  '20261210 eventos_del_servidor: el despachador llama al validador de límites');
select ok(pg_temp.cuerpo('public.progress_events_validate()') ~ 'new := public\.progress_events_validate_reset\(new\)',
  '20261212 reiniciar_progreso: el despachador llama al validador del reinicio del progreso');
select ok(pg_temp.cuerpo('public.progress_events_validate()') ~ 'new := public\.progress_events_validate_examen\(new\)',
  '20261214 examen_de_nivel: el despachador llama al validador de los eventos del examen');

-- Eventos del servidor (AD-21) -----------------------------------------------------------------------
-- La verificación de quién escribe un `server.*` es una lista de roles negados sobre `current_user`: toda función
-- `security definer` futura que inserte en `progress_events` debe fijar ella misma `type` y `source`.
select ok(pg_temp.cuerpo('public.progress_events_set_user()') ~ $re$current_user not in \('anon', 'authenticated', 'service_role'\)$re$
    and pg_temp.cuerpo('public.progress_events_set_user()') ~ 'new\.user_id := auth\.uid\(\)',
  '20261210 eventos_del_servidor: set_user conserva el user_id solo para eventos del servidor fuera de los clientes');
select ok(pg_temp.cuerpo('public.insert_server_event(uuid, text, jsonb, timestamptz, uuid)') ~ $re$'server\.%@%'$re$
    and pg_temp.cuerpo('public.insert_server_event(uuid, text, jsonb, timestamptz, uuid)') ~ $re$'0', 'server'$re$,
  '20261210 eventos_del_servidor: insert_server_event exige server.* y marca source = server');
select ok(pg_temp.cuerpo('public.insert_server_event(uuid, text, jsonb, timestamptz, uuid)') ~ 'el id ya es de otro evento',
  '20261210 eventos_del_servidor: insert_server_event no pierde un evento por choque de id');
select is((select array_agg(r.rolname::text order by r.rolname) from pg_roles r
    where r.rolname in ('anon', 'authenticated', 'service_role')
      and has_function_privilege(r.oid, 'public.insert_server_event(uuid, text, jsonb, timestamptz, uuid)', 'execute')),
  array['service_role'], '20261210 eventos_del_servidor: insert_server_event solo lo ejecuta service_role');

-- progress_events_validate_limits (cuerpo de progress_events_validate hasta 20261116) ------------------
select ok(pg_temp.cuerpo('public.progress_events_validate_limits(public.progress_events)') ~ 'max_xp_event constant integer := 250',
  '20261104 tope_de_xp: tope de XP por evento');
select ok(pg_temp.cuerpo('public.progress_events_validate_limits(public.progress_events)') ~ 'max_xp_day constant integer := 3000',
  '20261104 tope_de_xp: tope de XP diario');
select ok(pg_temp.cuerpo('public.progress_events_validate_limits(public.progress_events)') ~ 'max_events_day constant integer := 5000',
  '20261104 tope_de_xp: tope de eventos diario');
select ok(pg_temp.cuerpo('public.progress_events_validate_limits(public.progress_events)') ~ 'max_events_total constant integer := 20000',
  '20261113 tope_de_eventos_almacenados: tope de eventos guardados por cuenta');
select ok(pg_temp.cuerpo('public.progress_events_validate_limits(public.progress_events)') ~ $re$'demasiados eventos guardados' using errcode = 'PT429'$re$,
  '20261113 tope_de_eventos_almacenados: rechazo 429 al pasar el tope');
select ok(pg_temp.cuerpo('public.progress_events_validate_limits(public.progress_events)') ~ $re$pg_total_relation_size\('public\.progress_events'\)$re$,
  '20261116 freno_global_de_eventos: freno por el peso de la tabla');
select ok(pg_temp.cuerpo('public.progress_events_validate_limits(public.progress_events)') ~ 'linguapop\.max_events_bytes',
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


-- exam_start y exam_finalize (20261214, recreadas en 20261215 y 20261216) --------------------------------------
select ok(pg_temp.cuerpo('public.exam_start(uuid, text, jsonb)') ~ 'pg_advisory_xact_lock\(hashtextextended\(p_user::text, 0\)\)'
    and pg_temp.cuerpo('public.exam_start(uuid, text, jsonb)') ~ $re$feature_enabled_for\('curriculo_nuevo', p_user\)$re$
    and pg_temp.cuerpo('public.exam_start(uuid, text, jsonb)') ~ 'public\.exam_eligibility\(p_user, p_mode',
  '20261214 examen_de_nivel: empezar toma el candado y comprueba interruptor y elegibilidad');
select ok(pg_temp.cuerpo('public.exam_start(uuid, text, jsonb)') ~ $re$public\.ai_take\(p_user, 'examen'$re$
    and pg_temp.cuerpo('public.exam_start(uuid, text, jsonb)') ~ $re$'error', 'quota'$re$,
  '20261215 presupuesto_ia: empezar aparta de la reserva o responde quota');
select ok(pg_temp.cuerpo('public.exam_finalize(uuid, jsonb, boolean, uuid)') ~ $re$'server\.exam_attempt@1'$re$
    and pg_temp.cuerpo('public.exam_finalize(uuid, jsonb, boolean, uuid)') ~ $re$sqlstate 'PT409'$re$,
  '20261214 examen_de_nivel: finalizar escribe los eventos y tolera el PT409');
select ok(pg_temp.cuerpo('public.exam_finalize(uuid, jsonb, boolean, uuid)') ~ 'public\.ai_settle\(v_user, v_row\.ai_hold_id',
  '20261215 presupuesto_ia: finalizar ajusta el aparte del intento');
select ok(pg_temp.cuerpo('public.exam_start(uuid, text, jsonb)') ~ 'public\.exam_eligibility\(p_user, p_mode, p_grader\)'
    and pg_temp.cuerpo('public.exam_start(uuid, text, jsonb)') ~ 'case when v_ai then p_grader end',
  '20261216 escritura_con_ia: empezar exige la calibración de la combinación y la guarda en el intento');
select ok(pg_temp.cuerpo('public.exam_finalize(uuid, jsonb, boolean, uuid)') ~ $re$'error', 'ungraded'$re$
    and pg_temp.cuerpo('public.exam_finalize(uuid, jsonb, boolean, uuid)') ~ 'review_percent',
  '20261216 escritura_con_ia: finalizar exige nota en la escritura y marca la muestra para revisión');
select ok(pg_temp.cuerpo('public.exam_eligibility(uuid, text, jsonb)') ~ $re$'not_calibrated'$re$
    and strpos(pg_temp.cuerpo('public.exam_eligibility(uuid, text, jsonb)'), $re$'attempt_used'$re$)
      < strpos(pg_temp.cuerpo('public.exam_eligibility(uuid, text, jsonb)'), $re$'not_calibrated'$re$),
  '20261216 escritura_con_ia: la calibración se mira después del intento en curso y del día gastado');
-- Las firmas viejas ya no existen: nadie llama por error a la versión sin la combinación.
select is((select count(*)::integer from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname in ('exam_eligibility', 'exam_status', 'exam_start')
      and p.pronargs = 2), 0,
  '20261216 escritura_con_ia: borra las firmas de dos argumentos');
select is((select count(*)::integer from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname in ('exam_eligibility', 'exam_status', 'exam_start', 'exam_claim', 'exam_questions')), 5,
  '20261216 escritura_con_ia: una sola versión de cada función recreada');

-- exam_status, exam_questions y exam_load_bank (recreadas en 20261217) ------------------------------------------
select ok(pg_temp.cuerpo('public.exam_status(uuid, text, jsonb)') ~ 'v_settings := v_open\.settings'
    and pg_temp.cuerpo('public.exam_status(uuid, text, jsonb)') ~ $re$a\.status = 'pendiente_ia' and a\.retry_at <= now\(\)$re$,
  '20261217 escucha: estado arma las secciones de la retoma con los ajustes del intento y conserva los pendientes de 20261216');
select ok(pg_temp.cuerpo('public.exam_questions(uuid)') ~ $re$'plays', a\.plays$re$
    and pg_temp.cuerpo('public.exam_questions(uuid)') ~ $re$'text', case when a\.skill = 'write'$re$,
  '20261217 escucha: las preguntas traen plays en la escucha y conservan el texto de la escritura');
select ok(pg_temp.cuerpo('public.exam_load_bank(jsonb)') ~ $re$bucket_id = 'examen-audio'$re$
    and pg_temp.cuerpo('public.exam_load_bank(jsonb)') ~ 'kb\.transcript'
    and pg_temp.cuerpo('public.exam_load_bank(jsonb)') ~ 'no lleva opciones ni clave',
  '20261217 escucha: la carga verifica el audio, cruza la escucha por la frase y conserva la escritura de 20261216');

-- Recreadas en 20261226 (habla) ---------------------------------------------------------------------------------
select ok(pg_temp.cuerpo('public.exam_eligibility(uuid, text, jsonb)') ~ $re$status not in \('calificado', 'anulado'\)$re$
    and pg_temp.cuerpo('public.exam_status(uuid, text, jsonb)') ~ $re$status not in \('calificado', 'anulado'\)$re$,
  '20261226 habla: un intento anulado no es un intento en curso');
select ok(pg_temp.cuerpo('public.exam_status(uuid, text, jsonb)') ~ $re$'annulled'$re$,
  '20261226 habla: estado informa del intento anulado');
select ok(pg_temp.cuerpo('public.exam_questions(uuid)') ~ $re$'takes', public\.exam_voice_takes$re$,
  '20261226 habla: las preguntas traen las tomas subidas');
select ok(pg_temp.cuerpo('public.exam_claim(uuid)') ~ 'set voice_path = public\.exam_voice_path'
    and pg_temp.cuerpo('public.exam_claim(uuid)') ~ $re$interval '120 seconds'$re$
    and pg_temp.cuerpo('public.exam_claim(uuid)') ~ $re$an\.skill in \('read', 'listen'\) and k\.item_id$re$
    and pg_temp.cuerpo('public.exam_claim(uuid)') ~ $re$status = 'pendiente_ia' and retry_at <= now\(\)$re$,
  '20261226 habla: reclamar fija la toma y conserva el arriendo, la clave y el reintento de 20261216');
select ok(pg_temp.cuerpo('public.exam_ai_room(uuid)') ~ 'v_row\.ai_extra_day = v_today'
    and pg_temp.cuerpo('public.exam_ai_room(uuid)') ~ $re$public\.ai_take\(v_user, 'examen'$re$,
  '20261226 habla: el cupo toma otro aparte a lo sumo una vez por día');

-- Recreadas en 20261227 (plazo por sección) -----------------------------------------------------------------------
select ok(pg_temp.cuerpo('public.exam_expire(uuid)') ~ 'a\.day < public\.exam_today\(\)'
    and pg_temp.cuerpo('public.exam_expire(uuid)') ~ 'public\.exam_section_deadline\(a\)',
  '20261227 plazo_por_seccion: vence por el día (20261214) y por el plazo de la última sección');
select ok(pg_temp.cuerpo('public.exam_start(uuid, text, jsonb)') ~ 'public\.exam_sections\(v_settings\)\)\[1\], now\(\)',
  '20261227 plazo_por_seccion: empezar abre la primera sección');
select ok(pg_temp.cuerpo('public.exam_answer(uuid, uuid, integer, integer)') ~ $re$exam_section_accepts\(p_attempt, v_skill, interval '30 seconds'\)$re$
    and pg_temp.cuerpo('public.exam_answer_text(uuid, uuid, integer, text)') ~ $re$exam_section_accepts\(p_attempt, 'write', interval '30 seconds'\)$re$,
  '20261227 plazo_por_seccion: responder exige la sección actual en plazo');
select ok(pg_temp.cuerpo('public.exam_listen(uuid, uuid, integer, boolean)') ~ $re$exam_section_accepts\(p_attempt, 'listen'$re$
    and pg_temp.cuerpo('public.exam_listen(uuid, uuid, integer, boolean)') ~ $re$last_play_at > now\(\) - interval '30 seconds'$re$,
  '20261227 plazo_por_seccion: escuchar también, y conserva la gracia del reintento de 20261217');
select ok(pg_temp.cuerpo('public.exam_voice_take(uuid, uuid, integer, boolean)') ~ $re$exam_section_accepts\(p_attempt, 'speak', interval '120 seconds'\)$re$
    and pg_temp.cuerpo('public.exam_voice_take(uuid, uuid, integer, boolean)') ~ $re$'takes_used'$re$,
  '20261227 plazo_por_seccion: la voz también, con 120 s de gracia');
select ok(pg_temp.cuerpo('public.exam_submit(uuid, uuid)') ~ $re$'faltan_secciones'$re$,
  '20261227 plazo_por_seccion: enviar se niega con secciones por abrir');
select ok(pg_temp.cuerpo('public.exam_questions(uuid)') ~ 'a\.skill = t\.section',
  '20261227 plazo_por_seccion: solo las preguntas de la sección actual');
select ok(pg_temp.cuerpo('public.exam_status(uuid, text, jsonb)') ~ $re$'section', case when v_open\.status = 'abierto'$re$,
  '20261227 plazo_por_seccion: estado trae la sección actual');

-- Recreadas en 20261228 (simulacro) ---------------------------------------------------------------------------------
select ok(pg_temp.cuerpo('public.exam_eligibility(uuid, text, jsonb)') ~ $re$public\.exam_mocks_used\(p_user\) >= \(select s\.mocks_per_day$re$
    and strpos(pg_temp.cuerpo('public.exam_eligibility(uuid, text, jsonb)'), $re$'not_calibrated'$re$)
      < strpos(pg_temp.cuerpo('public.exam_eligibility(uuid, text, jsonb)'), $re$'sin_simulacro'$re$),
  '20261228 simulacro: límite diario del simulacro y, de último, el examen exige uno aprobado');
select ok(pg_temp.cuerpo('public.exam_start(uuid, text, jsonb)') ~ $re$p_mode not in \('examen', 'simulacro'\)$re$
    and strpos(pg_temp.cuerpo('public.exam_start(uuid, text, jsonb)'), $re$hashtextextended('ai_usage', 0)$re$)
      between 1 and strpos(pg_temp.cuerpo('public.exam_start(uuid, text, jsonb)'), 'public.ai_take('),
  '20261228 simulacro: empezar acepta los dos modos y mira la reserva con el candado de ai_usage, antes de apartar');
select ok(pg_temp.cuerpo('public.exam_finalize(uuid, jsonb, boolean, uuid)') ~ $re$'server\.mock_passed@1'$re$
    and pg_temp.cuerpo('public.exam_finalize(uuid, jsonb, boolean, uuid)') ~ $re$p_passed and v_row\.mode = 'examen'$re$,
  '20261228 simulacro: el simulacro aprobado escribe mock_passed; level_passed, solo el examen');
select ok(pg_temp.cuerpo('public.exam_status(uuid, text, jsonb)') ~ $re$'mocks', jsonb_build_object$re$
    and pg_temp.cuerpo('public.exam_status(uuid, text, jsonb)') ~ 'order by \(a\.mode = p_mode\) desc, a\.started_at',
  '20261228 simulacro: estado trae mocks y ordena los pendientes por modo');
select ok(pg_temp.cuerpo('public.progress_events_validate_examen(public.progress_events)') ~ $re$'server\.mock_passed@1'$re$
    and pg_temp.cuerpo('public.progress_events_validate_examen(public.progress_events)') ~ $re$'server\.level_passed@1'$re$
    and pg_temp.cuerpo('public.progress_events_validate_examen(public.progress_events)') ~ $re$'server\.exam_attempt@1'$re$,
  '20261228 simulacro: el validador del examen conoce los tres eventos');

-- Recreada en 20261229 (apelación) -------------------------------------------------------------------------------------
select ok(pg_temp.cuerpo('public.exam_status(uuid, text, jsonb)') ~ $re$'appeals', public\.exam_appeals_json\(p_user\)$re$
    and pg_temp.cuerpo('public.exam_status(uuid, text, jsonb)') ~ $re$'appeals_ready', public\.exam_appeals_ready\(p_user\)$re$,
  '20261229 apelacion: estado trae las apelaciones y las que faltan por aplicar');
select ok(pg_temp.cuerpo('public.exam_status(uuid, text, jsonb)') ~ 'public\.exam_today_result\(p_user, p_mode\)'
    and pg_temp.cuerpo('public.exam_today_result(uuid, text)') ~ $re$a\.graded_at at time zone 'America/Bogota'$re$,
  '20261229 apelacion: el resultado de hoy es el mismo que se puede apelar (20261214)');

-- Recreada en 20261230 (id de nivel por época) -------------------------------------------------------------------------
select ok(pg_temp.cuerpo('public.exam_level_passed_id(uuid, text)') ~ 'from public\.data_epoch',
  '20261230 id_de_nivel_por_epoca: el id de level_passed lleva la época de datos');

-- Recreadas en 20270101 (resumen) ----------------------------------------------------------------------------------------
select ok(pg_temp.cuerpo('public.ai_take(uuid, text, integer)') ~ $re$pg_advisory_xact_lock\(hashtextextended\('ai_usage', 0\)\)$re$
    and pg_temp.cuerpo('public.ai_take(uuid, text, integer)') ~ 'when v_exam then v_reserve'
    and pg_temp.cuerpo('public.ai_take(uuid, text, integer)') ~ 'day_utc < v_day_utc - 30',
  '20261215 presupuesto_ia: apartar conserva el candado, la reserva del examen y la limpieza de 30 días');
select ok(pg_temp.cuerpo('public.ai_take(uuid, text, integer)') ~ $re$\(u\.use = 'resumen'\) = v_summary$re$
    and pg_temp.cuerpo('public.ai_user_remaining(uuid)') ~ $re$u\.use <> 'resumen'$re$,
  '20270101 resumen: el resumen tiene su fondo y su tope, y no gasta turnos de Nova');
select is((select array_agg(distinct r.rolname::text) from pg_roles r, unnest(array[
      'public.ai_take(uuid, text, integer)', 'public.ai_user_remaining(uuid)']::regprocedure[]) f
    where r.rolname in ('anon', 'authenticated', 'service_role') and has_function_privilege(r.oid, f, 'execute')),
  array['service_role'], '20270101 resumen: recrearlas no las abre a los clientes');

select * from finish();
rollback;
