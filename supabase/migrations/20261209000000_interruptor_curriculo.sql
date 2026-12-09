-- Interruptor remoto «currículo nuevo» (iniciativa currículo A1–C2, épica motor de niveles,
-- historia 1: interruptor remoto y mapa de seis mundos, AD-23). Un valor global por proyecto de
-- Supabase (staging y producción tienen el suyo) más una lista de cuentas con encendido anticipado.
-- Ningún cliente lee ni escribe las tablas: la app pregunta con `feature_enabled`, que responde solo
-- por la cuenta de la sesión (sin sesión, solo el valor global).
--
-- Quien administra la base enciende una cuenta desde el editor SQL del panel (rol postgres):
--   insert into public.feature_flag_accounts (key, user_id)
--   select 'curriculo_nuevo', id from auth.users where email = '<correo>';
-- y enciende para todos con:
--   update public.feature_flags set enabled = true where key = 'curriculo_nuevo';

create table public.feature_flags (
  key text primary key,
  enabled boolean not null default false
);

create table public.feature_flag_accounts (
  key text not null references public.feature_flags (key) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  primary key (key, user_id)
);

alter table public.feature_flags enable row level security;
alter table public.feature_flag_accounts enable row level security;
revoke all on table public.feature_flags from public, anon, authenticated;
revoke all on table public.feature_flag_accounts from public, anon, authenticated;

-- ¿Está encendido `p_key` para la sesión actual? Una clave desconocida está apagada.
create function public.feature_enabled(p_key text) returns boolean
  language sql
  stable
  security definer
  set search_path = ''
as $$
  select coalesce((select f.enabled from public.feature_flags f where f.key = p_key), false)
    or exists (
      select 1 from public.feature_flag_accounts a
      where a.key = p_key and a.user_id = (select auth.uid())
    )
$$;

revoke all on function public.feature_enabled(text) from public, anon, authenticated;
grant execute on function public.feature_enabled(text) to anon, authenticated;

insert into public.feature_flags (key, enabled) values ('curriculo_nuevo', false);
