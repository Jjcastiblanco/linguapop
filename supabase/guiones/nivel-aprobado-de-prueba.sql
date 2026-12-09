-- Prueba manual de eventos del servidor (currículo A1–C2, motor de niveles, historia 2; AD-21).
-- Se pega en el editor SQL del panel de Supabase (staging), que corre como postgres, dueño de
-- `insert_server_event`. Cambiar el correo (las tres veces) por el de la cuenta de prueba antes de correrlo.
--
-- Inserta `server.level_passed@1` con `{"level":"A1"}` para esa cuenta y muestra sus eventos del servidor.
-- Correrlo dos veces inserta dos eventos (cada vez con un id nuevo). La app de hoy los ignora al bajar
-- (`parseKnownEvents`), así que debe seguir sincronizando sin errores.

-- Si el correo no es de ninguna cuenta, falla aquí con un error claro en vez de mostrar resultados vacíos.
do $$
begin
  if not exists (select 1 from auth.users where email = 'correo@ejemplo.com') then
    raise exception 'no hay ninguna cuenta con ese correo: revisa el correo del guion';
  end if;
end;
$$;

with cuenta as (
  select id from auth.users where email = 'correo@ejemplo.com'
)
select public.insert_server_event(cuenta.id, 'server.level_passed@1', '{"level":"A1"}'::jsonb) as id_insertado
from cuenta;

select e.id, e.type, e.payload, e.source, e.data_epoch, e.status, e.received_at
from public.progress_events e
join auth.users u on u.id = e.user_id
where u.email = 'correo@ejemplo.com'
  and e.type like 'server.%'
order by e.received_at desc;
