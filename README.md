# LinguaPop

App para aprender inglés (interfaz en español, nivel A1–A2) con lecciones gamificadas, repaso de errores y llamadas con Nova. Se publica como PWA y como APK de Android.

## Requisitos de desarrollo

- Node 24 LTS (la versión está en `.nvmrc`)
- pnpm 10

## Comandos

```bash
pnpm install        # instala las dependencias del monorepo
pnpm -r build       # compila todos los paquetes y apps
pnpm lint           # revisa las reglas de frontera entre capas (ESLint)
pnpm test           # corre las pruebas (Vitest)
pnpm format:check   # revisa el formato (Prettier)
```

## Estructura

```text
packages/domain/    # reglas del juego en TypeScript puro
packages/content/   # esquemas y contenido
apps/app/           # app React (web y Android)
apps/admin/         # panel de administración de contenido
legacy/             # copia sin cambios de la versión heredada (PWA de un solo archivo)
linguapop.html      # versión heredada original, se retira al alcanzar paridad
```

## Staging

Cada cambio que entra a `main` publica la web (`apps/app`) en Cloudflare Pages, en el proyecto `linguapop-staging`, mediante `.github/workflows/staging.yml`. Necesita dos secretos del repositorio en GitHub: `CLOUDFLARE_API_TOKEN` (permiso _Cloudflare Pages: Edit_) y `CLOUDFLARE_ACCOUNT_ID`. Sin ellos el flujo avisa y no despliega.

La app es una PWA instalable que abre sin conexión (`vite-plugin-pwa`, configurada en `apps/app/vite.config.ts`). Su service worker nunca atiende `/legacy/`: la navegación la excluye y nada de `legacy/` se precachea, y una prueba lo comprueba sobre el build real. Una versión nueva no se activa sola: la app muestra «Hay una versión nueva · Actualizar» en las pantallas principales (nunca sobre una lección o llamada) y recarga solo cuando el estudiante lo pide; además comprueba si hay versión nueva cada hora y al volver a la pestaña.

## Android

`apps/app/android/` es el proyecto nativo de Capacitor 8 (`appId` `app.linguapop.mobile`, Android 13 o superior). `pnpm --filter @linguapop/app cap:sync` compila la app en modo `native` (`dist-native`, sin service worker) y la copia al proyecto. El Android SDK local es opcional: el APK de depuración se compila en GitHub Actions.

Cada push a `main` compila el APK (`.github/workflows/android.yml`) y lo publica en la versión previa [`android-debug`](../../releases/tag/android-debug) como `linguapop-debug.apk`; su `versionName` lleva el SHA del commit. Los PR que tocan la app lo compilan para comprobar que no se rompe, sin firma estable y sin publicar. Para poder instalar cada versión encima de la anterior sin perder el progreso, el APK se firma con una clave de depuración estable guardada en cuatro secretos del repositorio: `ANDROID_DEBUG_KEYSTORE_BASE64` (el keystore en base64), `ANDROID_DEBUG_KEYSTORE_PASSWORD`, `ANDROID_DEBUG_KEY_ALIAS` y `ANDROID_DEBUG_KEY_PASSWORD`. Sin ellos se firma con una clave temporal y el flujo avisa.

La web de staging también sirve la versión heredada en `/legacy/` (se abre en `/legacy/linguapop.html`) hasta que la app nueva alcance paridad.

## Supabase

Entornos: local (CLI de Supabase con Docker), `staging` y `production` (dos proyectos gratuitos). El esquema vive en `supabase/migrations/`; no se edita desde el panel.

```bash
pnpm db:start   # levanta Supabase en local (requiere Docker en ejecución)
pnpm db:reset   # recrea la base local aplicando todas las migraciones
pnpm db:stop
```

`.github/workflows/migraciones.yml` aplica las migraciones a `staging` en cada cambio de `main`, y a `production` solo a mano. Cada entorno de GitHub (`staging` y `production`) necesita el secreto `SUPABASE_DB_PASSWORD` y las variables `SUPABASE_PROJECT_REF` (identificador del proyecto) y `SUPABASE_POOLER_HOST` (host del session pooler, del botón «Connect» del panel: `aws-N-<región>.pooler.supabase.com`). No usa token de cuenta: solo puede escribir en esa base. Sin ellos el flujo avisa y no aplica nada.

Restaurar un respaldo: `.github/workflows/respaldo.yml` exporta cada semana la base de producción cifrada con `age`. `scripts/restaurar-respaldo.sh` descarga el último artefacto en verde con `gh` (o usa `--archivo respaldo-<fecha>.tar.gz.age`), lo descifra con la llave privada (por defecto `~/llaves-linguapop/respaldo-age.txt`, o `--llave <ruta>`) en un directorio temporal que se borra al salir, y lo restaura en una instancia de Supabase local aparte (`linguapop-restauracion`, puertos 553xx, con las versiones de Auth y Storage que corre producción; la de desarrollo no se toca). Solo imprime conteos de cuentas, perfiles, eventos, liga y contenido. Requiere Docker y `age`; los archivos de audio del bucket no van en el respaldo. Al terminar, apaga la instancia con `pnpm exec supabase --workdir "${XDG_CACHE_HOME:-$HOME/.cache}/linguapop-restauracion" stop --no-backup`.

```bash
scripts/restaurar-respaldo.sh
```
