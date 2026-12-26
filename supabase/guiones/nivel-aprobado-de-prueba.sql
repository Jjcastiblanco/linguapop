-- Prueba manual de eventos del servidor (currículo A1–C2, motor de niveles, historia 2; AD-21).
-- Se pega en el editor SQL del panel de Supabase (staging), que corre como postgres, dueño de
-- `insert_server_event`. Cambiar el correo (dos veces: `v_correo` y el select final).
--
-- Inserta `server.level_passed@1` con {"level": "A1"} para esa cuenta y muestra sus eventos del
-- servidor. El id es el UUID v5 de la cuenta, el nivel y la época de datos (AD-40), el mismo que usa el examen: correrlo
-- dos veces, o aprobar después el examen de A1, deja un solo evento por época. La app los pliega al bajarlos
-- (motor de niveles, historia 6): con el interruptor encendido, A1 se ve alcanzado con insignia y A2 queda abierto como TU NIVEL.
--
-- Líneas cortas y sin textos JSON entre comillas: al pegar, un salto de línea dentro de un texto
-- rompía el guion («Character with value 0x0a must be escaped»).

do $$
declare
  v_correo text := 'correo@ejemplo.com';
  v_cuenta uuid;
begin
  select id into v_cuenta
  from auth.users
  where email = v_correo;
  if v_cuenta is null then
    raise exception 'no hay cuenta con ese correo';
  end if;
  perform public.insert_server_event(
    v_cuenta,
    'server.level_passed@1',
    jsonb_build_object('level', 'A1'),
    now(),
    public.exam_level_passed_id(v_cuenta, 'A1')
  );
end;
$$;

select e.type, e.payload, e.source,
       e.data_epoch, e.status
from public.progress_events e
join auth.users u on u.id = e.user_id
where u.email = 'correo@ejemplo.com'
  and e.type like 'server.%';
