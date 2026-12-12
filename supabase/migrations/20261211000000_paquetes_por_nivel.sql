-- Paquetes de contenido por nivel (iniciativa currículo A1–C2, épica motor de niveles: publicar
-- paquetes por nivel, AD-17 y AD-19). Cada nivel se publica aparte como un `LevelPack` de
-- `schema_version` 2, sin tocar `content_snapshots` ni `content_latest`, que siguen sirviendo al
-- currículo de la versión 1.
--
-- La versión de un paquete sale de una secuencia global: es única y crece entre todos los niveles,
-- y es el `contentVersion` que llevarán los eventos. Hay un puntero `latest` por nivel; publicar un
-- nivel solo mueve el suyo. Lo publicado no cambia nunca.
--
-- Como en la versión 1, ningún cliente escribe en las tablas: todo pasa por funciones que corren
-- con los permisos de su dueño y comprueban el rol de la sesión (`content_role()`). Autores y
-- publicadores guardan y descartan borradores; solo un publicador publica.

create sequence public.content_pack_version_seq as bigint;

create table public.content_pack (
  id uuid primary key default gen_random_uuid(),
  level text not null check (level in ('A1', 'A2', 'B1', 'B2', 'C1', 'C2')),
  version bigint not null unique check (version >= 1),
  schema_version integer not null default 2 check (schema_version = 2),
  content jsonb not null check (jsonb_typeof(content) = 'object'),
  status text not null default 'draft' check (status in ('draft', 'published')),
  created_at timestamptz not null default now(),
  published_at timestamptz,
  updated_by uuid references auth.users (id) on delete set null,
  updated_at timestamptz not null default now(),
  check ((status = 'published') = (published_at is not null)),
  -- Para que el puntero de un nivel solo apunte a un paquete de ese nivel.
  unique (id, level)
);

-- A lo sumo un borrador por nivel: guardar de nuevo lo reemplaza.
create unique index content_pack_un_borrador_por_nivel
  on public.content_pack (level) where status = 'draft';

-- Un puntero `latest` por nivel.
create table public.content_pack_latest (
  level text primary key check (level in ('A1', 'A2', 'B1', 'B2', 'C1', 'C2')),
  pack_id uuid not null,
  foreign key (pack_id, level) references public.content_pack (id, level)
);

alter table public.content_pack enable row level security;
alter table public.content_pack_latest enable row level security;

-- Cualquiera, también quien no ha iniciado sesión, lee lo publicado.
create policy content_pack_read_published on public.content_pack
  for select to anon, authenticated
  using (status = 'published');

-- Autores y publicadores leen además los borradores.
create policy content_pack_read_drafts on public.content_pack
  for select to authenticated
  using (public.content_role() in ('author', 'publisher'));

create policy content_pack_latest_read_published on public.content_pack_latest
  for select to anon, authenticated
  using (
    exists (
      select 1 from public.content_pack p
      where p.id = pack_id and p.status = 'published'
    )
  );

revoke all on public.content_pack, public.content_pack_latest from anon, authenticated;
grant select on public.content_pack, public.content_pack_latest to anon, authenticated;
revoke all on sequence public.content_pack_version_seq from anon, authenticated;

-- Guardar un borrador ---------------------------------------------------------------------------
-- Su versión se toma de la secuencia al crearlo; reemplazarlo la conserva (la huella `updated_at`
-- protege la publicación). Una versión descartada deja un hueco: solo se pide única y creciente.
-- Aquí solo se comprueba la forma; el contenido lo valida la herramienta de publicación con el
-- validador de `packages/content`, junto con los niveles inferiores publicados.

create function public.save_pack_draft(p_level text, p_content jsonb)
  returns table (id uuid, version bigint)
  language plpgsql
  security definer
  set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  draft_id uuid;
  draft_version bigint;
begin
  if uid is null then
    raise exception 'se necesita una sesión abierta' using errcode = '28000';
  end if;
  if coalesce(public.content_role() not in ('author', 'publisher'), true) then
    raise exception 'solo autores y publicadores guardan borradores' using errcode = '42501';
  end if;
  if p_level is null or p_level not in ('A1', 'A2', 'B1', 'B2', 'C1', 'C2') then
    raise exception 'nivel no válido' using errcode = '22023';
  end if;
  if p_content is null or jsonb_typeof(p_content) <> 'object'
     or p_content -> 'schemaVersion' is distinct from '2'::jsonb
     or p_content -> 'level' is distinct from to_jsonb(p_level)
     or jsonb_typeof(p_content -> 'units') is distinct from 'array'
     or jsonb_array_length(p_content -> 'units') = 0
     or exists (
       select 1 from jsonb_array_elements(p_content -> 'units') u
       where jsonb_typeof(u) <> 'object'
         or jsonb_typeof(u -> 'id') is distinct from 'string'
         or u -> 'level' is distinct from to_jsonb(p_level)
     ) then
    raise exception 'el contenido debe ser un paquete con schemaVersion 2, el mismo nivel y unidades de ese nivel con id'
      using errcode = '22023';
  end if;
  if octet_length(p_content::text) > 2097152 then
    raise exception 'el contenido pasa de 2 MiB' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtext('content_pack:' || p_level));

  select p.id, p.version into draft_id, draft_version
  from public.content_pack p
  where p.level = p_level and p.status = 'draft';

  if draft_id is null then
    insert into public.content_pack (level, version, content, updated_by, updated_at)
    values (p_level, nextval('public.content_pack_version_seq'), p_content, uid, now())
    returning content_pack.id, content_pack.version into draft_id, draft_version;
  else
    update public.content_pack p
    set content = p_content, updated_by = uid, updated_at = now()
    where p.id = draft_id;
  end if;

  return query select draft_id, draft_version;
end;
$$;

-- Descartar el borrador de un nivel -------------------------------------------------------------

create function public.discard_pack_draft(p_level text) returns boolean
  language plpgsql
  security definer
  set search_path = ''
as $$
declare
  removed integer;
begin
  if auth.uid() is null then
    raise exception 'se necesita una sesión abierta' using errcode = '28000';
  end if;
  if coalesce(public.content_role() not in ('author', 'publisher'), true) then
    raise exception 'solo autores y publicadores descartan borradores' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtext('content_pack:' || coalesce(p_level, '')));
  delete from public.content_pack p
  where p.level = p_level and p.status = 'draft';
  get diagnostics removed = row_count;
  return removed > 0;
end;
$$;

-- Publicar un nivel -----------------------------------------------------------------------------
-- Solo un publicador, y solo el borrador de ese nivel con esa versión y la misma huella
-- `updated_at` que leyó al revisarlo. Convierte el borrador en publicado y mueve solo el puntero
-- de ese nivel; no hay forma de volver atrás un puntero desde aquí.

create function public.publish_pack(p_level text, p_version bigint, p_updated_at timestamptz)
  returns bigint
  language plpgsql
  security definer
  set search_path = ''
as $$
declare
  draft public.content_pack;
begin
  if auth.uid() is null then
    raise exception 'se necesita una sesión abierta' using errcode = '28000';
  end if;
  if public.content_role() is distinct from 'publisher' then
    raise exception 'solo un publicador publica' using errcode = '42501';
  end if;
  if p_level is null or p_level not in ('A1', 'A2', 'B1', 'B2', 'C1', 'C2') then
    raise exception 'nivel no válido' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtext('content_pack:' || p_level));

  select * into draft
  from public.content_pack p
  where p.level = p_level and p.version = p_version and p.status = 'draft';
  if not found then
    raise exception 'no hay un borrador de ese nivel con esa versión' using errcode = 'P0002';
  end if;
  if p_updated_at is distinct from draft.updated_at then
    raise exception 'el borrador cambió desde que se revisó' using errcode = '40001';
  end if;

  update public.content_pack p
  set status = 'published', published_at = now(), updated_by = auth.uid(), updated_at = now()
  where p.id = draft.id;

  insert into public.content_pack_latest (level, pack_id)
  values (p_level, draft.id)
  on conflict (level) do update set pack_id = excluded.pack_id;

  return p_version;
end;
$$;

revoke all on function public.save_pack_draft(text, jsonb) from public, anon, authenticated;
revoke all on function public.discard_pack_draft(text) from public, anon, authenticated;
revoke all on function public.publish_pack(text, bigint, timestamptz) from public, anon, authenticated;
grant execute on function public.save_pack_draft(text, jsonb) to authenticated;
grant execute on function public.discard_pack_draft(text) to authenticated;
grant execute on function public.publish_pack(text, bigint, timestamptz) to authenticated;
