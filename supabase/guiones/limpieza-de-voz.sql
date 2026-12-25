-- Limpieza de la voz del examen (épica examen de nivel, historia 6; AD-44). Se pega en el editor SQL del panel de
-- Supabase, que corre como postgres. Una vez por entorno, después de publicar la función `examen`.
--
-- Cada hora (minuto 23) el trabajo `purge-exam-voice` llama a la operación `limpiar` de la función `examen`, que borra
-- la voz de más de 47 horas y la de cuentas borradas. Necesita la dirección de la función de ESTE proyecto: sin ella
-- no borra nada y solo deja un aviso en el registro de la base.
--
-- Cambiar <proyecto> por la referencia del proyecto (en local, usar http://kong:8000/functions/v1/examen).

-- 1. Guardar la dirección.
insert into public.exam_voice_cleanup (function_url)
values ('https://<proyecto>.supabase.co/functions/v1/examen')
on conflict (singleton) do update
  set function_url = excluded.function_url;

-- 2. Correrla ahora, sin esperar la hora.
select public.purge_exam_voice();

-- 3. Unos segundos después: la respuesta. Debe ser 200 con {"ok":true,"borrados":n,"fallidos":0}. Se guardan pocas
--    horas; `error_msg` o `timed_out` dicen por qué falló.
select r.created, r.status_code, r.content, r.timed_out, r.error_msg
from net._http_response r
order by r.created desc
limit 5;

-- 4. Las últimas corridas del trabajo programado (`succeeded` = hizo la llamada; el resultado está en el paso 3).
select d.start_time, d.status, d.return_message
from cron.job_run_details d
join cron.job j on j.jobid = d.jobid
where j.jobname = 'purge-exam-voice'
order by d.start_time desc
limit 5;

-- 5. Comprobación: debe dar 0. Si no, la limpieza no está borrando y se pasa el máximo prometido de 48 horas.
select count(*) as voz_de_mas_de_48_h
from storage.objects o
where o.bucket_id = 'examen-voz'
  and o.created_at < now() - interval '48 hours';
