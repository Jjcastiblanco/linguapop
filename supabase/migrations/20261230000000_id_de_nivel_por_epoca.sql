-- El id de `server.level_passed@1` lleva la época de datos (épica examen de nivel, historia 12; AD-33, AD-40).
--
-- Era uno por cuenta y nivel. Tras subir la época, volver a aprobar el nivel daba el id del evento viejo, que
-- `insert_server_event` ignora por repetido: la persona se quedaba en el nivel anterior sin ningún error. En la época 1
-- el id es el de siempre, así que lo ya guardado no cambia ni se duplica; desde la 2, la época entra en el nombre.
--
-- Misma firma: `exam_finalize`, `exam_appeal_apply` y los guiones no cambian, y conserva sus permisos. Pasa a `stable`
-- porque lee la época, y a `security definer` porque ningún rol de la API lee `data_epoch`.
create or replace function public.exam_level_passed_id(p_user uuid, p_level text) returns uuid
  language sql
  stable
  security definer
  set search_path = ''
as $$
  select extensions.uuid_generate_v5(public.exam_event_namespace(),
    p_user::text || ':server.level_passed@1:' || p_level
      || case when e.epoch > 1 then ':' || e.epoch else '' end)
  from (select coalesce((select d.epoch from public.data_epoch d), 1) as epoch) e
$$;
