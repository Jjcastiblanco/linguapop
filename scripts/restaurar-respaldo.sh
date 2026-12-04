#!/usr/bin/env bash
# Restauración probada de un exporte de producción (épica 8, R5).
#
# Toma el último artefacto en verde de `.github/workflows/respaldo.yml` (o el `.age` que se le dé),
# lo descifra con la llave privada de age en un directorio temporal que se borra al salir (también si
# falla), levanta una segunda instancia de Supabase local aparte (project_id `linguapop-restauracion`,
# puertos 553xx, sin migraciones ni semilla; la de desarrollo no se toca) y restaura `roles.sql`,
# `schema.sql` y `data.sql` en una sola transacción con el psql del contenedor de la base. Al final
# imprime solo conteos; nada de los volcados sale por pantalla ni se copia al repositorio.
#
# Requisitos: Docker en marcha, `curl`, `age`, la llave privada (por defecto ~/llaves-linguapop/respaldo-age.txt)
# y, sin --archivo, `gh` con sesión iniciada en este repositorio. No hace falta psql en el equipo.
#
# Uso:
#   scripts/restaurar-respaldo.sh                              # último respaldo en verde de GitHub
#   scripts/restaurar-respaldo.sh --archivo respaldo-<fecha>.tar.gz.age [--llave <ruta>]
#
# Comprueba: que el exporte se descifra, que roles, esquema y datos se cargan sin errores en una base
# vacía y cuántas cuentas, perfiles, eventos, filas de liga y versiones de contenido trae, y qué versión
# de contenido queda vigente. Límite: los archivos de audio del bucket no van en el volcado (solo sus
# metadatos en storage.objects).
#
# Cada corrida recrea la instancia de restauración desde cero. Si la restauración falla, la instancia
# queda levantada para inspeccionarla. Apagarla:
#   pnpm exec supabase --workdir "${XDG_CACHE_HOME:-$HOME/.cache}/linguapop-restauracion" stop --no-backup
set -euo pipefail

llave="$HOME/llaves-linguapop/respaldo-age.txt"
archivo=""

fallar() {
  echo "restaurar-respaldo: $*" >&2
  exit 1
}

while [ $# -gt 0 ]; do
  case "$1" in
    --archivo)
      [ $# -ge 2 ] || fallar "--archivo necesita una ruta."
      archivo="$2"
      shift 2
      ;;
    --llave)
      [ $# -ge 2 ] || fallar "--llave necesita una ruta."
      llave="$2"
      shift 2
      ;;
    -h | --help)
      sed -n '2,/^set -euo/p' "$0" | sed '$d' | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *) fallar "opción desconocida: $1 (usa --archivo y --llave)." ;;
  esac
done

raiz="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
instancia="${XDG_CACHE_HOME:-$HOME/.cache}/linguapop-restauracion"
proyecto="linguapop-restauracion"
# Producción, solo para leer qué versión de Auth y Storage corre: la URL y la clave publicable son
# públicas (las mismas de ping.yml). El volcado trae las tablas de auth y storage con las columnas de
# esas versiones, así que la instancia de restauración debe arrancar con las mismas.
produccion_url="https://bpctazsycowgtwppzxnx.supabase.co"
produccion_clave="sb_publishable_R8WsCKoKOIyi8qtm1C_yUQ_Ib_cyVue"
contenedor="supabase_db_$proyecto"

# Comprobaciones antes de descifrar nada.
command -v docker > /dev/null 2>&1 || fallar "no se encuentra docker."
docker info > /dev/null 2>&1 || fallar "Docker no está en marcha."
command -v age > /dev/null 2>&1 || fallar "no se encuentra age (instálalo: sudo apt install age)."
[ -f "$llave" ] || fallar "no existe la llave privada $llave (usa --llave <ruta>)."
if [ -n "$archivo" ]; then
  [ -f "$archivo" ] || fallar "no existe el archivo $archivo."
else
  command -v gh > /dev/null 2>&1 || fallar "no se encuentra gh (o usa --archivo <respaldo.tar.gz.age>)."
fi
[ -f "$raiz/supabase/config.toml" ] || fallar "no se encuentra supabase/config.toml en $raiz."
(cd "$raiz" && pnpm exec supabase --version) > /dev/null 2>&1 ||
  fallar "no se puede correr la CLI de Supabase (corre pnpm install en $raiz)."

umask 077
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

if [ -z "$archivo" ]; then
  run="$(cd "$raiz" && gh run list --workflow respaldo.yml --status success --limit 1 \
    --json databaseId --jq '.[0].databaseId // empty')" || fallar "gh no pudo listar las corridas de respaldo.yml."
  [ -n "$run" ] || fallar "no hay corridas en verde de respaldo.yml."
  echo "Descargando el respaldo de la corrida $run…"
  (cd "$raiz" && gh run download "$run" --dir "$tmp/descarga") > /dev/null ||
    fallar "gh no pudo descargar el artefacto de la corrida $run."
  archivo="$(find "$tmp/descarga" -name 'respaldo-*.tar.gz.age' -print -quit)"
  [ -n "$archivo" ] || fallar "el artefacto de la corrida $run no trae un respaldo-*.tar.gz.age."
fi
echo "Respaldo: $(basename "$archivo")"

age -d -i "$llave" -o "$tmp/respaldo.tar.gz" "$archivo" ||
  fallar "age no pudo descifrar $(basename "$archivo") con $llave."
mkdir "$tmp/datos"
tar -xzf "$tmp/respaldo.tar.gz" -C "$tmp/datos" || fallar "el archivo descifrado no es un tar.gz válido."
rm -f "$tmp/respaldo.tar.gz"
roles="$(find "$tmp/datos" -name roles.sql -print -quit)"
[ -n "$roles" ] || fallar "el respaldo no trae roles.sql."
volcado="$(dirname "$roles")"
for f in roles schema data; do
  [ -s "$volcado/$f.sql" ] || fallar "el respaldo no trae $f.sql o está vacío."
done

# Instancia aparte: copia de la configuración con otro project_id, puertos 553xx y sin semilla.
mkdir -p "$instancia/supabase"
rm -rf "$instancia/supabase/migrations" "$instancia/supabase/seed.sql"
sed -E \
  -e 's/^project_id = .*/project_id = "'"$proyecto"'"/' \
  -e 's/\b543([0-9]{2})\b/553\1/g' \
  "$raiz/supabase/config.toml" |
  awk '/^\[/ { seccion = $0 } seccion == "[db.seed]" && /^enabled *=/ { $0 = "enabled = false" } { print }' \
    > "$instancia/supabase/config.toml"
grep -qx "project_id = \"$proyecto\"" "$instancia/supabase/config.toml" ||
  fallar "no se pudo preparar la configuración de la instancia de restauración."

# La CLI arranca con las versiones de `supabase/.temp/*-version` si existen.
mkdir -p "$instancia/supabase/.temp"
rm -f "$instancia/supabase/.temp/gotrue-version" "$instancia/supabase/.temp/storage-version"
auth_version="$(curl -fsS --max-time 15 -H "apikey: $produccion_clave" "$produccion_url/auth/v1/health" |
  grep -oE '"version":"v[0-9]+\.[0-9]+\.[0-9]+"' | grep -oE 'v[0-9.]+')" || auth_version=""
storage_version="$(curl -fsS --max-time 15 -H "apikey: $produccion_clave" "$produccion_url/storage/v1/version" |
  grep -oE '^[0-9]+\.[0-9]+\.[0-9]+$')" || storage_version=""
if [ -n "$auth_version" ] && [ -n "$storage_version" ]; then
  echo "$auth_version" > "$instancia/supabase/.temp/gotrue-version"
  echo "v$storage_version" > "$instancia/supabase/.temp/storage-version"
  echo "Versiones de producción: Auth $auth_version, Storage v$storage_version."
else
  echo "Aviso: no se pudo leer la versión de Auth o Storage de producción; se usan las de la CLI." >&2
fi

echo "Recreando la instancia $proyecto (puertos 553xx)…"
cd "$raiz"
pnpm exec supabase --workdir "$instancia" stop --no-backup > /dev/null 2>&1 || true
if ! pnpm exec supabase --workdir "$instancia" start \
  -x realtime,imgproxy,mailpit,postgres-meta,studio,edge-runtime,logflare,vector,supavisor \
  > "$tmp/arranque" 2>&1; then
  grep -iE 'error|failed' "$tmp/arranque" | grep -v -i 'key' | tail -n 5 >&2 || true
  fallar "no se pudo levantar la instancia de restauración."
fi
docker inspect "$contenedor" > /dev/null 2>&1 || fallar "no aparece el contenedor $contenedor."

# Como supabase_admin (el superusuario del contenedor): roles.sql trae `GRANT SET ON PARAMETER`, que
# postgres no puede dar. Los dueños de los objetos vienen en el volcado (`ALTER … OWNER TO`).
echo "Restaurando roles, esquema y datos en una sola transacción…"
if ! {
  cat "$volcado/roles.sql" "$volcado/schema.sql"
  echo 'SET session_replication_role = replica;'
  cat "$volcado/data.sql"
} | docker exec -i "$contenedor" psql -U supabase_admin -d postgres \
  -v ON_ERROR_STOP=1 --single-transaction -q -f - > /dev/null 2> "$tmp/errores"; then
  # Solo las líneas ERROR: (DETAIL y CONTEXT pueden traer filas).
  grep 'ERROR:' "$tmp/errores" >&2 || echo "(psql falló sin línea ERROR:)" >&2
  echo "La instancia queda levantada para inspeccionarla. Apagarla:" >&2
  echo "  pnpm exec supabase --workdir \"$instancia\" stop --no-backup" >&2
  exit 1
fi

# Un conteo que falla (tabla ausente, sin permiso) sale como «?» y la corrida termina con error.
contar() {
  docker exec -i "$contenedor" psql -U postgres -d postgres -X -At -v ON_ERROR_STOP=1 -c "$1" 2> /dev/null || {
    touch "$tmp/conteo-fallido"
    echo "?"
  }
}

echo
echo "Restauración cargada sin errores. Conteos:"
echo "  cuentas (auth.users):          $(contar 'select count(*) from auth.users')"
echo "  perfiles:                      $(contar 'select count(*) from public.profiles')"
echo "  eventos de progreso:           $(contar 'select count(*) from public.progress_events')"
echo "  cohortes de liga:              $(contar 'select count(*) from public.league_cohorts')"
echo "  miembros de liga:              $(contar 'select count(*) from public.league_members')"
echo "  versiones de contenido:        $(contar 'select count(*) from public.content_snapshots')"
vigente="$(contar 'select s.version from public.content_latest l join public.content_snapshots s on s.id = l.snapshot_id where l.schema_version = 1')"
echo "  contenido vigente (esquema 1): versión ${vigente:-ninguna}"
echo
echo "La instancia sigue levantada. Apagarla:"
echo "  pnpm exec supabase --workdir \"$instancia\" stop --no-backup"
if [ -e "$tmp/conteo-fallido" ]; then
  echo "Algún conteo falló («?»): la restauración no está completa." >&2
  exit 1
fi
