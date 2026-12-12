-- Versión mínima de la app (iniciativa currículo A1–C2, épica motor de niveles, AD-36). Un valor por
-- proyecto de Supabase (staging y producción tienen el suyo): la app trae su versión fija en el
-- código (`CLIENT_VERSION`) y, si queda por debajo de la mínima, muestra «Actualiza LinguaPop» y deja
-- de enviar eventos. Ningún cliente lee ni escribe la tabla: la app pregunta con `min_client_version`.
--
-- Quien administra la base la cambia desde el editor SQL del panel (rol postgres):
--   update public.app_settings set min_client_version = 2;  -- bloquea las apps con versión 1
--   update public.app_settings set min_client_version = 1;  -- desbloquea

create table public.app_settings (
  -- Una sola fila: la clave solo puede ser `true`.
  id boolean primary key default true check (id),
  min_client_version int not null check (min_client_version >= 1)
);

alter table public.app_settings enable row level security;
revoke all on table public.app_settings from public, anon, authenticated;

-- La versión mínima de la app que este entorno acepta.
create function public.min_client_version() returns int
  language sql
  stable
  security definer
  set search_path = ''
as $$
  select s.min_client_version from public.app_settings s where s.id
$$;

revoke all on function public.min_client_version() from public, anon, authenticated;
grant execute on function public.min_client_version() to anon, authenticated;

-- La semilla no bloquea a nadie: la primera versión de la app es la 1.
insert into public.app_settings (min_client_version) values (1);
