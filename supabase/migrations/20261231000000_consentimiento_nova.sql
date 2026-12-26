-- Consentimiento para hablar con Nova (épica 14, historia 14.4). La charla pasa por un proveedor de inteligencia
-- artificial, así que la persona acepta antes un aviso propio y puede retirarlo desde Perfil. Se guardan solo la
-- versión del aviso, cuándo se aceptó y cuándo se retiró; nunca la charla. Se borra con la cuenta.
--
-- Qué versión hace falta lo decide la función `nova` (`NOVA_CONSENT_VERSION`), no la base.

create table public.nova_consents (
  user_id uuid primary key references auth.users (id) on delete cascade,
  version integer not null check (version between 1 and 1000),
  accepted_at timestamptz not null default now(),
  withdrawn_at timestamptz
);

-- Sin acceso directo: solo por las funciones de abajo.
alter table public.nova_consents enable row level security;
revoke all on public.nova_consents from public, anon, authenticated;

-- La versión que esta cuenta tiene aceptada; nula si nunca aceptó o si la retiró. Solo para la función `nova`.
create function public.nova_consent_of(p_user uuid) returns integer
  language sql
  stable
  security definer
  set search_path = ''
as $$
  select version from public.nova_consents where user_id = p_user and withdrawn_at is null
$$;

revoke all on function public.nova_consent_of(uuid) from public, anon, authenticated;
grant execute on function public.nova_consent_of(uuid) to service_role;

-- Lo mismo para la persona de la sesión, y solo lo suyo.
create function public.my_nova_consent() returns integer
  language sql
  stable
  security definer
  set search_path = ''
as $$
  select version from public.nova_consents where user_id = auth.uid() and withdrawn_at is null
$$;

revoke all on function public.my_nova_consent() from public, anon, authenticated;
grant execute on function public.my_nova_consent() to authenticated;

-- Aceptar la versión que la app mostró. Repetirlo no cambia la fecha, y una app vieja no rebaja una versión más
-- nueva que siga aceptada.
create function public.accept_nova_consent(p_version integer) returns void
  language plpgsql
  security definer
  set search_path = ''
as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then
    raise exception 'se necesita una sesión abierta' using errcode = '28000';
  end if;
  insert into public.nova_consents as c (user_id, version) values (uid, p_version)
  on conflict (user_id) do update
    set version = excluded.version, accepted_at = now(), withdrawn_at = null
    where c.withdrawn_at is not null or c.version < excluded.version;
end;
$$;

revoke all on function public.accept_nova_consent(integer) from public, anon, authenticated;
grant execute on function public.accept_nova_consent(integer) to authenticated;

-- Retirarlo. Sin nada aceptado no hace nada.
create function public.withdraw_nova_consent() returns void
  language plpgsql
  security definer
  set search_path = ''
as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then
    raise exception 'se necesita una sesión abierta' using errcode = '28000';
  end if;
  update public.nova_consents set withdrawn_at = now() where user_id = uid and withdrawn_at is null;
end;
$$;

revoke all on function public.withdraw_nova_consent() from public, anon, authenticated;
grant execute on function public.withdraw_nova_consent() to authenticated;
