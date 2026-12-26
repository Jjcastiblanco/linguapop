-- Simulacro aprobado de prueba (épica examen de nivel, historia 8; AD-40, AD-41): abre el examen de un nivel sin
-- presentar el simulacro. Solo para cuentas de prueba. Se pega en el editor SQL del panel de Supabase (staging), que
-- corre como postgres, dueño de `insert_server_event`. Cambiar el correo (dos veces: `v_correo` y el select final)
-- y, si hace falta, el nivel.
--
-- Inserta `server.mock_passed@1` con un intento inventado, fijo por cuenta, nivel y época: correrlo dos veces deja un
-- solo evento. Tras «Borrar todo el progreso» hay que correrlo otra vez. No da nivel ni insignia, y no cuenta en los
-- simulacros del día.
--
-- Líneas cortas y sin textos JSON entre comillas: al pegar, un salto de línea dentro de un texto rompía el guion.

do $$
declare
  v_correo text := 'correo@ejemplo.com';
  v_nivel text := 'A1';
  v_cuenta uuid;
  v_epoca integer;
  v_intento uuid;
begin
  select id into v_cuenta
  from auth.users
  where email = v_correo;
  if v_cuenta is null then
    raise exception 'no hay cuenta con ese correo';
  end if;
  select coalesce(max(epoch), 1) into v_epoca
  from public.data_epoch;
  v_intento := extensions.uuid_generate_v5(
    public.exam_event_namespace(),
    concat_ws(':', 'simulacro-de-prueba', v_cuenta, v_nivel, v_epoca)
  );
  perform public.insert_server_event(
    v_cuenta,
    'server.mock_passed@1',
    jsonb_build_object('attempt_id', v_intento, 'level', v_nivel),
    now(),
    public.exam_mock_passed_id(v_intento)
  );
end;
$$;

select e.type, e.payload, e.source,
       e.data_epoch, e.status
from public.progress_events e
join auth.users u on u.id = e.user_id
where u.email = 'correo@ejemplo.com'
  and e.type like 'server.%';
