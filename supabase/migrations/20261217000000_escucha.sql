-- Sección de escucha del examen de nivel (épica examen de nivel, historia 3; AD-42, AD-47, AD-50, AD-51).
--
-- El examen pide 8 preguntas de escucha, de 4 opciones y calificadas por clave como la lectura (`exam_claim` ya
-- califica `listen` por clave). Cada pregunta del banco trae la frase hablada (`transcript`), que se guarda con la
-- clave en `exam_item_keys` y nunca sale del servidor; su audio vive en el bucket privado `examen-audio` con un
-- nombre opaco (sha256 de la frase, la voz y la velocidad, calculado por `pnpm examen:cargar`), guardado en
-- `exam_items.audio_path`.
--
-- La app nunca recibe la ruta: `estado` solo trae `plays` por slot de escucha y la URL firmada (180 s) la entrega
-- la operación `escuchar` de la función, después de que `exam_listen` cuente la reproducción. Cada slot se oye a lo
-- sumo dos veces (la primera y una repetición), también tras recargar la app. Un reintento (la app lo pide cuando
-- no le llegó la respuesta o el audio no sonó) dentro de los 30 s del último conteo se vuelve a firmar sin contar.
--
-- Subir `listen_count` a 8 cierra el examen (`not_eligible`, `sin_banco`) en todo nivel sin 8 preguntas de escucha
-- y hace que la carga exija 24 de escucha en cada (nivel, tipo) con preguntas.
--
-- Despliegue: esta migración va antes que la función `examen` nueva (`escuchar`); en staging los dos workflows
-- corren a la vez y se acepta un 503 breve; en producción, migración y luego función, a mano.

-- Audio de la escucha: bucket privado ----------------------------------------------------------------------

-- Privado (sin dirección pública), solo MP3 de hasta 1 MiB. Si ya existía, se fuerza a esta forma.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('examen-audio', 'examen-audio', false, 1048576, array['audio/mpeg'])
on conflict (id) do update
  set public = false, file_size_limit = 1048576, allowed_mime_types = array['audio/mpeg'];

-- Solo publicadores suben (con nombre de hash) y leen (para comparar lo subido). Nadie más: ni anon ni las
-- estudiantes; la función firma con su cliente de servicio. Nadie actualiza ni borra desde un cliente.
create policy examen_audio_insert_publisher on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'examen-audio'
    and name ~ '^[0-9a-f]{64}\.mp3$'
    and public.content_role() = 'publisher'
  );

create policy examen_audio_select_publisher on storage.objects
  for select to authenticated
  using (bucket_id = 'examen-audio' and public.content_role() = 'publisher');

-- Banco y respuestas -------------------------------------------------------------------------------------

-- Nombre del objeto del audio en `examen-audio`. Toda pregunta de escucha nueva lo trae (las anteriores a esta
-- migración, si las hubiera, no se validan: `not valid`).
alter table public.exam_items
  add column audio_path text check (audio_path is null or audio_path ~ '^[0-9a-f]{64}\.mp3$');
alter table public.exam_items
  add constraint exam_items_listen_audio check (skill <> 'listen' or audio_path is not null) not valid;

-- La frase hablada, junto a la clave: nunca sale del servidor.
alter table public.exam_item_keys
  add column transcript text check (transcript is null or char_length(transcript) between 1 and 1000);

-- Reproducciones contadas por slot de escucha y la hora del último conteo (gracia de 30 s).
alter table public.exam_answers
  add column plays integer not null default 0 check (plays between 0 and 2),
  add column last_play_at timestamptz;

-- Ajustes (AD-50) ------------------------------------------------------------------------------------------

update public.exam_settings set listen_count = 8;

-- Preguntas del intento ------------------------------------------------------------------------------------

-- La de 20261216 con `plays` en los slots de escucha (sin ruta ni frase: la URL sale solo de `escuchar`).
create or replace function public.exam_questions(p_attempt uuid) returns jsonb
  language sql
  stable
  security definer
  set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
      'slot', a.slot,
      'skill', a.skill,
      'passage', i.prompt -> 'passage',
      'question', i.prompt -> 'question',
      'options', case when a.option_order is null then '[]'::jsonb else (
        select jsonb_agg((
          select o ->> 'text' from jsonb_array_elements(i.options) o where o ->> 'id' = ord.id
        ) order by ord.n)
        from jsonb_array_elements_text(a.option_order) with ordinality as ord(id, n)
      ) end,
      'answer', case when a.option_order is null then null else (
        select (ord.n - 1)::integer
        from jsonb_array_elements_text(a.option_order) with ordinality as ord(id, n)
        where ord.id = a.answer
      ) end,
      'text', case when a.skill = 'write' then a.answer end
    ) || case when a.skill = 'listen' then jsonb_build_object('plays', a.plays) else '{}'::jsonb end
    order by a.slot), '[]'::jsonb)
  from public.exam_answers a
  join public.exam_items i on i.id = a.item_id
  where a.attempt_id = p_attempt
$$;

-- `estado`: el de 20261216; con un intento en curso, `sections` sale de los ajustes que el intento copió al
-- empezar (AD-50), no de los actuales: un cambio de ajustes no cambia las secciones de un examen retomado.
create or replace function public.exam_status(p_user uuid, p_mode text default 'examen', p_grader jsonb default null)
  returns jsonb
  language plpgsql
  security definer
  set search_path = ''
as $$
declare
  v_elig jsonb;
  v_open public.exam_attempts;
  v_last public.exam_attempts;
  v_settings jsonb := public.exam_settings_json();
begin
  perform pg_advisory_xact_lock(hashtextextended(p_user::text, 0));
  perform public.exam_expire(p_user);
  v_elig := public.exam_eligibility(p_user, p_mode, p_grader);

  select * into v_open from public.exam_attempts a
  where a.user_id = p_user and a.mode = p_mode and a.status <> 'calificado'
  limit 1;
  -- El último calificado hoy en Bogotá, aunque haya empezado ayer (enviado o vencido tras la medianoche).
  select * into v_last from public.exam_attempts a
  where a.user_id = p_user and a.mode = p_mode and a.status = 'calificado'
    and (a.day = public.exam_today()
      or (a.graded_at at time zone 'America/Bogota')::date = public.exam_today())
  order by a.graded_at desc
  limit 1;
  -- Retoma: las secciones del intento en curso, con los ajustes copiados al empezar.
  if v_open.id is not null then
    v_settings := v_open.settings;
  end if;

  return jsonb_build_object(
    'level', v_elig ->> 'level',
    'can_start', v_elig -> 'blocked' = 'null'::jsonb,
    'blocked', v_elig -> 'blocked',
    'detalle', v_elig -> 'detalle',
    'reopens_at', v_elig -> 'reopens_at',
    'attempt', case when v_open.id is null then null else jsonb_build_object(
      'id', v_open.id,
      'status', v_open.status,
      'level', v_open.level,
      'started_at', v_open.started_at,
      'questions', case when v_open.status = 'abierto' then public.exam_questions(v_open.id) else '[]'::jsonb end
    ) end,
    'result', case when v_last.id is null then null else jsonb_build_object(
      'attempt_id', v_last.id,
      'level', v_last.level,
      'passed', v_last.passed,
      'scores', v_last.scores
    ) end,
    'sections', (
      select coalesce(jsonb_agg(jsonb_build_object(
          'skill', s, 'count', (v_settings -> s ->> 'count')::integer,
          'minutes', (v_settings -> s ->> 'minutes')::integer) order by n), '[]'::jsonb)
      from unnest(array['read', 'listen', 'write', 'speak']) with ordinality as k(s, n)
      where (v_settings -> s ->> 'count')::integer > 0
    ),
    'pending', (
      select coalesce(jsonb_agg(a.id), '[]'::jsonb) from public.exam_attempts a
      where a.user_id = p_user
        and (a.status in ('enviado', 'vencido')
          or (a.status = 'calificando' and a.lease_until < now())
          or (a.status = 'pendiente_ia' and a.retry_at <= now()))
    )
  );
end;
$$;

-- `escuchar` ------------------------------------------------------------------------------------------------

-- Cuenta una reproducción del slot de escucha `p_slot` de un intento abierto de hoy y devuelve la ruta del audio
-- para que la función la firme: { path, plays }. Con las guardas de `exam_answer` (candado, vencer, dueña,
-- abierto). A lo sumo 2 por slot; la tercera es { error: 'invalid', detalle: 'listen_used' }. Un reintento
-- (`p_retry`) dentro de los 30 s del último conteo devuelve la ruta sin contar (red, reproducción automática o
-- decodificación fallidas); fuera de la gracia cuenta como una reproducción más.
create function public.exam_listen(p_user uuid, p_attempt uuid, p_slot integer, p_retry boolean default false)
  returns jsonb
  language plpgsql
  security definer
  set search_path = ''
as $$
declare
  v_answer public.exam_answers;
  v_path text;
  v_plays integer;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_user::text, 0));
  perform public.exam_expire(p_user);
  if not exists (
    select 1 from public.exam_attempts a
    where a.id = p_attempt and a.user_id = p_user and a.status = 'abierto'
  ) then
    return jsonb_build_object('error', 'invalid', 'detalle', 'cerrado');
  end if;
  select * into v_answer from public.exam_answers an
  where an.attempt_id = p_attempt and an.slot = p_slot and an.skill = 'listen';
  if v_answer.attempt_id is null then
    return jsonb_build_object('error', 'invalid');
  end if;
  select i.audio_path into v_path from public.exam_items i where i.id = v_answer.item_id;
  if v_path is null then
    return jsonb_build_object('error', 'invalid');
  end if;
  if coalesce(p_retry, false) and v_answer.last_play_at > now() - interval '30 seconds' then
    return jsonb_build_object('path', v_path, 'plays', v_answer.plays);
  end if;
  if v_answer.plays >= 2 then
    return jsonb_build_object('error', 'invalid', 'detalle', 'listen_used');
  end if;
  update public.exam_answers
  set plays = plays + 1, last_play_at = now()
  where attempt_id = p_attempt and slot = p_slot
  returning plays into v_plays;
  return jsonb_build_object('path', v_path, 'plays', v_plays);
end;
$$;

-- Carga del banco (AD-47) --------------------------------------------------------------------------------

-- La de 20261216 con escucha: `{ id, version, level, skill: 'listen', kind, transcript, audio, question,
-- options, answer }`, sin `passage`. `audio` es el nombre del objeto en `examen-audio` (lo calcula y sube el guion
-- antes de llamar) y debe existir. `audio` y `transcript` no van en otras habilidades. Una pregunta de escucha se
-- cruza entre examen y simulacro por su frase hablada, no por su enunciado.
create or replace function public.exam_load_bank(p_bank jsonb) returns jsonb
  language plpgsql
  security definer
  set search_path = ''
as $$
declare
  v_item jsonb;
  v_key text;
  v_version integer;
  v_prompt jsonb;
  v_options jsonb;
  v_answer text;
  v_ai boolean;
  v_listen boolean;
  v_transcript text;
  v_audio text;
  v_existing public.exam_items;
  v_id uuid;
  v_new integer := 0;
  v_same integer := 0;
  v_settings jsonb := public.exam_settings_json();
  v_bad record;
begin
  if public.content_role() is distinct from 'publisher' then
    raise exception 'solo un publicador carga el banco del examen' using errcode = '42501';
  end if;
  if jsonb_typeof(p_bank -> 'items') is distinct from 'array' or jsonb_array_length(p_bank -> 'items') = 0 then
    raise exception 'el banco no trae preguntas' using errcode = '22023';
  end if;

  for v_item in select value from jsonb_array_elements(p_bank -> 'items') loop
    v_key := v_item ->> 'id';
    if jsonb_typeof(v_item -> 'version') is distinct from 'number' then
      raise exception 'la pregunta % no tiene versión', coalesce(v_key, '?') using errcode = '22023';
    end if;
    v_version := (v_item ->> 'version')::integer;
    v_ai := v_item ->> 'skill' in ('write', 'speak');
    v_listen := v_item ->> 'skill' = 'listen';
    v_options := case when v_ai then null else v_item -> 'options' end;
    v_answer := case when v_ai then null else v_item ->> 'answer' end;
    v_transcript := case when v_listen then v_item ->> 'transcript' end;
    v_audio := case when v_listen then v_item ->> 'audio' end;
    if v_key is null or jsonb_typeof(v_item -> 'question') is distinct from 'string'
      or coalesce(v_item ->> 'kind', '') not in ('examen', 'simulacro')
      or coalesce(v_item ->> 'skill', '') not in ('read', 'listen', 'write', 'speak')
      or coalesce(v_item ->> 'level', '') not in ('A1', 'A2', 'B1', 'B2', 'C1', 'C2')
      or (v_item ? 'passage' and jsonb_typeof(v_item -> 'passage') is distinct from 'string') then
      raise exception 'la pregunta % no tiene la forma esperada', coalesce(v_key, '?') using errcode = '22023';
    end if;
    -- Escritura y habla: tarea abierta, sin opciones ni clave.
    if v_ai and (v_item ? 'options' or v_item ? 'answer') then
      raise exception 'la tarea % no lleva opciones ni clave', v_key using errcode = '22023';
    end if;
    -- Escucha: la frase hablada y su audio, sin texto que leer.
    if not v_listen and (v_item ? 'transcript' or v_item ? 'audio') then
      raise exception 'la pregunta % no es de escucha: no lleva transcript ni audio', v_key using errcode = '22023';
    end if;
    if v_listen and (jsonb_typeof(v_item -> 'transcript') is distinct from 'string'
      or btrim(v_transcript) = '' or char_length(v_transcript) > 1000) then
      raise exception 'la pregunta de escucha % no trae su transcript', v_key using errcode = '22023';
    end if;
    if v_listen and v_item ? 'passage' then
      raise exception 'la pregunta de escucha % no lleva passage', v_key using errcode = '22023';
    end if;
    if v_listen and (jsonb_typeof(v_item -> 'audio') is distinct from 'string'
      or v_audio !~ '^[0-9a-f]{64}\.mp3$') then
      raise exception 'la pregunta de escucha % no trae el nombre de su audio', v_key using errcode = '22023';
    end if;
    if v_listen and not exists (
      select 1 from storage.objects o where o.bucket_id = 'examen-audio' and o.name = v_audio
    ) then
      raise exception 'el audio de la pregunta de escucha % no está en el bucket examen-audio', v_key
        using errcode = '23503';
    end if;
    if not v_ai and (
      jsonb_typeof(v_options) is distinct from 'array' or jsonb_array_length(v_options) < 2
      or exists (
        select 1 from jsonb_array_elements(v_options) o
        where jsonb_typeof(o -> 'id') is distinct from 'string' or jsonb_typeof(o -> 'text') is distinct from 'string'
      )
      or (select count(distinct o ->> 'id') from jsonb_array_elements(v_options) o) <> jsonb_array_length(v_options)
      or not exists (select 1 from jsonb_array_elements(v_options) o where o ->> 'id' = v_answer)) then
      raise exception 'la pregunta % no tiene la forma esperada', v_key using errcode = '22023';
    end if;
    v_prompt := jsonb_strip_nulls(jsonb_build_object('passage', v_item -> 'passage', 'question', v_item -> 'question'));

    select * into v_existing from public.exam_items i where i.item_key = v_key and i.version = v_version;
    if v_existing.id is not null then
      if v_existing.prompt <> v_prompt or v_existing.options is distinct from v_options
        or v_existing.level <> v_item ->> 'level' or v_existing.skill <> v_item ->> 'skill'
        or v_existing.kind <> v_item ->> 'kind'
        or v_existing.audio_path is distinct from v_audio
        or (select k.correct_option from public.exam_item_keys k where k.item_id = v_existing.id)
          is distinct from v_answer
        or (select k.transcript from public.exam_item_keys k where k.item_id = v_existing.id)
          is distinct from v_transcript then
        raise exception 'la pregunta % versión % ya está cargada con otro contenido: sube la versión', v_key, v_version
          using errcode = '23505';
      end if;
      v_same := v_same + 1;
      continue;
    end if;
    insert into public.exam_items (item_key, version, level, skill, kind, prompt, options, audio_path)
    values (v_key, v_version, v_item ->> 'level', v_item ->> 'skill', v_item ->> 'kind', v_prompt, v_options, v_audio)
    returning id into v_id;
    if not v_ai then
      insert into public.exam_item_keys (item_id, correct_option, transcript) values (v_id, v_answer, v_transcript);
    end if;
    v_new := v_new + 1;
  end loop;

  -- Cruce: una misma pregunta no puede estar en examen y en simulacro. Mismo id; en lectura y escritura, mismo
  -- enunciado; en escucha, misma frase hablada (el enunciado, «What does she want?», se puede repetir).
  if exists (
    select 1 from public.exam_items a
    join public.exam_items b on a.kind = 'examen' and b.kind = 'simulacro'
    left join public.exam_item_keys ka on ka.item_id = a.id
    left join public.exam_item_keys kb on kb.item_id = b.id
    where a.item_key = b.item_key
      or (a.skill <> 'listen' and b.skill <> 'listen'
        and a.prompt -> 'question' = b.prompt -> 'question'
        and a.prompt -> 'passage' is not distinct from b.prompt -> 'passage')
      or (a.skill = 'listen' and b.skill = 'listen'
        and lower(regexp_replace(btrim(ka.transcript), '\s+', ' ', 'g'))
          = lower(regexp_replace(btrim(kb.transcript), '\s+', ' ', 'g')))
  ) then
    raise exception 'hay preguntas que están a la vez en examen y en simulacro' using errcode = '23514';
  end if;

  -- Al menos 3 veces lo que pide un intento, por nivel y tipo con preguntas y habilidad con cantidad > 0.
  select g.level, g.kind, s.skill, s.needed,
    (select count(distinct i.item_key) from public.exam_items i
      where i.level = g.level and i.kind = g.kind and i.skill = s.skill) as have
  into v_bad
  from (select distinct i.level, i.kind from public.exam_items i) g
  cross join lateral (
    select k.skill, 3 * (v_settings -> k.skill ->> 'count')::integer as needed
    from unnest(array['read', 'listen', 'write', 'speak']) as k(skill)
    where (v_settings -> k.skill ->> 'count')::integer > 0
  ) s
  where (select count(distinct i.item_key) from public.exam_items i
      where i.level = g.level and i.kind = g.kind and i.skill = s.skill) < s.needed
  order by g.level, g.kind, s.skill
  limit 1;
  if found then
    raise exception 'banco corto: % % % tiene % preguntas y necesita al menos %',
      v_bad.level, v_bad.kind, v_bad.skill, v_bad.have, v_bad.needed using errcode = '23514';
  end if;

  return jsonb_build_object(
    'nuevas', v_new,
    'sin_cambios', v_same,
    'por_nivel', (
      select coalesce(jsonb_object_agg(t.clave, t.n), '{}'::jsonb) from (
        select i.level || ' ' || i.kind || ' ' || i.skill as clave, count(distinct i.item_key) as n
        from public.exam_items i group by i.level, i.kind, i.skill
      ) t
    )
  );
end;
$$;

-- Permisos ------------------------------------------------------------------------------------------------

-- `exam_questions`, `exam_status` y `exam_load_bank` conservan sus permisos (`create or replace`, misma firma):
-- las dos primeras, solo service_role; la carga, la sesión de un publicador.
revoke all on function public.exam_listen(uuid, uuid, integer, boolean) from public, anon, authenticated;
grant execute on function public.exam_listen(uuid, uuid, integer, boolean) to service_role;
