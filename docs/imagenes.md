# Imágenes: cómo funcionan las subidas y las rutas

Documento de la rama `perf/imagenes`. Primera parte: **estado antes de esta rama** (así estaba en `develop`/`main`
el 15 dic 2026). La segunda parte (solución nueva) se añade al final de este archivo.

## 1. Estado anterior

### Dónde viven las imágenes

| Tipo | Ruta pública | Dónde está | Quién la gestiona |
|---|---|---|---|
| Imágenes de diseño por defecto (`logo.jpg`, `portada.jpg`, `ford.jpg`, `tesla.jpg`, iconos) | `/img/…` | `alayan/web/public/img/` → se copian a `alayan/dist/img/` al compilar. Van en el repositorio | Desarrollador (git) |
| Fotos de `/guia` | `/img/guia/…` | `alayan/web/public/img/guia/` | Desarrollador (git) |
| **Subidas desde el panel** (logo, portada, fotos de la flota) | `/uploads/<archivo>` | Volumen de Railway: `/data/uploads/` (carpeta `uploads` junto al fichero de la BBDD, `DB_PATH`) | Panel `/admin` y `/admin/flota` |

Las subidas **no están en git**: viven solo en el volumen. Por eso las fotos pesadas de producción no se ven en el repo.

### Nombres de archivo

- Logo y portada: `/uploads/<slot>-<marca de tiempo>.<ext>` con `slot` ∈ `logo`, `hero` (`IMAGE_SLOTS`, `lib/content.js`).
- Flota: `/uploads/car-<idCoche>-<marca de tiempo>.<ext>`.
- `ext` sale de los **primeros bytes** del archivo (no del nombre que mande el navegador): `jpg`, `png` o `webp`.
- La BBDD (`settings`) guarda solo la ruta (`/uploads/…`), nunca el archivo. La flota admite como ruta `/img/…` o `/uploads/…`
  (`IMG_RE` en `lib/fleet.js`), 15 fotos por coche y 12 coches como máximo.

### Flujo de subida

1. En el **navegador**, `shrinkImage()` (`alayan/panel/assets/panel.js`) reduce la foto antes de subirla: lado mayor ≤ 1920 px.
   Flota → WebP (calidad 0,82). Logo y portada → JPG/PNG (los usan los emails y WhatsApp). **Si falla o «no mejora», sube la
   original sin avisar.**
2. `POST /api/panel/fleet/:id/images` o `POST /api/panel/images/:slot` (solo `admin`). Cuerpo en crudo (`Content-Type: image/*`),
   **máximo 8 MB** (`express.raw`; si se pasa, el navegador recibe 413).
3. El servidor comprueba los **primeros bytes** (JPG `FF D8 FF`, PNG, WebP `RIFF…WEBP`). No decodifica la imagen: no valida
   dimensiones ni que el archivo esté sano.
4. Se escribe **tal cual** en `/data/uploads/` (sin conversión, sin reducción, sin rotación EXIF) y se guarda la ruta.

### Borrado

- Cambiar el logo/portada borra del disco el archivo anterior (`removeUpload`).
- Quitar una foto de un coche (`PUT /api/panel/fleet`) borra del disco el archivo.
- Es decir: **en el sistema anterior, quitar una foto desde el panel destruye la original.** Es un comportamiento deliberado del
  panel; esta rama no lo cambia (solo borra también las versiones derivadas).

### Servir

- `/uploads` → `express.static(UPLOADS_DIR, { maxAge: '30d' })`. Sin versiones por tamaño: **todas las visitas descargan el archivo
  completo**, aunque se pinte en 340 px.
- `/img` y `/assets` → `express.static(dist)` con `maxAge: '7d'`.
- La web (React) recibe las rutas dentro de `window.__ALAYAN_CONTENT__` (flota y `images.logo`/`images.hero`).

### Copia de seguridad

`lib/backup.js` recorre `readdirSync(uploadsDir)` y lee **cada entrada como un archivo** para subirlo a R2. **No puede haber
subcarpetas dentro de `uploads/`** (daría `EISDIR` y rompería la copia nocturna). Condición de diseño para esta rama.

### Medición de partida (producción, 15 dic 2026)

La web de producción carga las fotos de la flota sin versiones por tamaño:

| Foto | Peso |
|---|---|
| `car-ford-…810815.png` | 4.567 KiB |
| `car-ford-…811384.png` | 4.409 KiB |
| `car-ford-…810103.jpg` | 4.118 KiB |
| `car-ford-…811894.jpg` | 3.675 KiB |
| `car-ford-…812317.jpg` | 2.588 KiB |
| `car-ford-…932013998.jpg` | 1.555 KiB |
| 3 × Tesla | 302–324 KiB |
| Ford y Tesla originales (`…499058231`, `…499059086`) | 76 y 127 KiB |

Transferido al cargar la portada (Lighthouse): **12,4 MB en escritorio y 20,5 MB en móvil**, solo de fotos de flota.

---

# Parte 2 — Solución implementada (rama `perf/imagenes`, fase 1)

## Qué hace

1. **Al subir** (`POST /api/panel/images/:slot` y `/fleet/:id/images`): además de los *magic bytes*, `images.validate()` decodifica
   la imagen con Sharp y rechaza (400, mensaje en español) formatos que no sean JPG/PNG/WebP, animadas, corruptas, lados < 32 px
   o > 12 000 px y más de 50 Mpx. El **original se guarda tal cual** en `/data/uploads/` (nunca se sobrescribe ni se recomprime).
2. **Variantes**: WebP de **480, 960 y 1600 px** de ancho (calidad 80, sin ampliar, sin EXIF/GPS) en `/data/uploads-cache/<ancho>/<archivo>.webp`.
   Se generan (a) en segundo plano tras cada subida, (b) al arrancar para las fotos existentes (`IMAGE_WARMUP=false` lo desactiva) y
   (c) bajo demanda en la primera petición. La caché está **fuera de `uploads/`** porque la copia nocturna (`lib/backup.js`) recorre
   `uploads/` entera y una subcarpeta la rompería; además se puede borrar sin perder nada.
3. **Ruta** `GET /uploads/w/<ancho>/<archivo>`: 404 si el ancho no es 480/960/1600 o el nombre no es válido; sirve la variante con
   `Cache-Control: immutable, 1 año`. **Respaldo:** si Sharp no carga o la conversión falla, responde con el original (caché 5 min).
4. **Front** (`ResponsiveImage.jsx`): `srcset` 480w/960w/1600w, `sizes` según el diseño, `width`/`height` reales (el servidor los
   añade a cada coche como `sizes: [[w,h]|null]`), `loading="lazy"` y `decoding="async"` (`priority` para la imagen principal) y, si la
   variante falla (`onError` o error previo a la hidratación), vuelve al `src` original. Las imágenes estáticas `/img/…` no se tocan.
5. **Panel**: las miniaturas de `/admin/flota` piden la variante de 480 px y, si falla, el original (`onerror`).
6. **Script** `node scripts/optimize-images.js [uploads] [cache]`: genera todo de una vez e imprime la tabla original → variantes.

## Compatibilidad de Sharp con Railway

- `sharp@0.35` lleva binarios precompilados por plataforma (`@img/sharp-linux-x64` + `libvips`); el `package-lock.json` los incluye.
  La imagen `node:20-slim` es Debian glibc x64: `npm ci` los instala sin compilar nada y `npm prune --omit=dev` los conserva
  (`sharp` es dependencia normal). Requiere Node ≥ 20.9 (la imagen trae 20.x reciente).
- **Limitación honesta:** no hay Docker ni WSL en esta máquina, así que no se ha probado en Linux. Se ha probado en Windows (tests y
  mediciones). La validación real es el *build* de staging: en los logs **no** debe aparecer «Sharp no está disponible».
  Si apareciera, la web sigue funcionando igual que antes (sirve originales y valida solo la cabecera).
- Memoria: `sharp.cache(false)`, 1 hilo de libvips y máximo 2 conversiones simultáneas.

## Resultados (datos de producción copiados a local, mismas condiciones)

Peso de las 11 fotos de la flota:

| | Originales | 960 px (lo que se descarga normalmente) |
|---|---|---|
| Total | **21,5 MiB** | **0,8 MiB** |
| Ford 4,5 MB (PNG) | 4.567 KiB | 77 KiB (480 px: 25 KiB) |
| Ford 4,1 MB (JPG) | 4.118 KiB | 59 KiB |
| Ford 4,4 MB (PNG) | 4.409 KiB | 99 KiB |

Lighthouse local (mediana de 3 ejecuciones, servidor con las mismas fotos de producción):

| | Antes | Después |
|---|---|---|
| Móvil — peso total transferido | 21.215 KiB | **1.515 KiB** |
| Móvil — fotos subidas | 20.510 KiB | 806 KiB |
| Móvil — LCP / rendimiento | 6,7 s / 67 | 5,8 s / 68 |
| Escritorio — peso total | 13.129 KiB | **1.365 KiB** |
| Escritorio — fotos subidas | 12.425 KiB | 657 KiB |
| Escritorio — LCP / rendimiento | 1,22 s / 96 | 1,12 s / 97 |
| CLS | 0,004 / 0,001 | 0,004 / 0,001 |

Transferido realmente (no confundir con lo almacenado): al cargar la portada en escritorio se piden **6 fotos = 492 KiB**; tras
recorrer todos los carruseles y la página entera, 13 peticiones = 901 KiB (antes ~12–21 MB). El panel `/admin/flota` carga sus
11 miniaturas con 109 KiB.

Comprobaciones: 0 imágenes rotas (escritorio y móvil 390 px); todas con `width`/`height`; con las variantes bloqueadas a propósito
la página sigue mostrando las 11 fotos desde el original; `npm test` 78/0 (incluye subida válida, PNG corrupto, dimensiones fuera
de rango, ancho no permitido, archivo inexistente, respaldo de un original ilegible y carpeta de subidas limpia).

**Lo que NO se ha demostrado:** el CLS 0,37 y los 82 de escritorio que dio PageSpeed no se reproducen en local (CLS 0,001). Hipótesis
sin probar: el cambio de fuente del titular al competir con 12 MB de fotos. Hay que medir en staging con PageSpeed. El rendimiento
móvil sigue limitado por JS (hidratación 330 ms, `/assets/700-*.js` 186 ms) y por el titular, no por las imágenes: fases 2–3.

## Desplegar sin afectar a producción

1. No fusionar nada en `main`. Subir la rama (`git push origin perf/imagenes`) y **solo después** abrir un PR contra `develop`
   (o apuntar temporalmente el *trigger* de staging a la rama). `main` y producción no se tocan.
2. Staging (`taxi-web-staging`, su propia BBDD y volumen) construye con el Dockerfile; el `COPY scripts` ya está incluido.
3. Revisar los logs de arranque: sin «Sharp no está disponible» y con el calentamiento de variantes. Primera carga de `/` con la caché vacía
   es algo más lenta (genera bajo demanda); después es inmediata.
4. Subir una foto de prueba en `/admin/flota` y comprobar `/uploads/w/480/<archivo>`. Medir `/` en PageSpeed.
5. Para producción: PR `develop` → `main` como siempre. Reversión: volver al commit anterior; los originales siguen intactos y
   `uploads-cache/` se puede borrar sin consecuencias.

## Qué es genérico (módulo de la futura plantilla) y qué es de Alayan

| Pieza | Tipo |
|---|---|
| `lib/images.js` (validación, variantes, ruta, respaldo, `warm`) | **Genérico**: no conoce el negocio; solo recibe `uploadsDir`, `cacheDir`, anchos y calidad |
| `web/src/ResponsiveImage.jsx` | **Genérico** (solo asume la ruta `/uploads/w/<ancho>/<archivo>`) |
| `scripts/optimize-images.js` | **Genérico** |
| Ruta `/uploads/w/…` y llamadas de `server.js` (subidas, `removeUpload`, `siteData().sizes`) | Pegamento: se copia con el módulo |
| Anchos `[480, 960, 1600]` y `sizes` (`Fleet.jsx`, `App.jsx`, `RoutePage.jsx`) | **Específico de Alayan** (depende del diseño) |
| Las fotos de `/data/uploads` y `web/public/img` | **Del cliente**: no se reutilizan en otra web sin su autorización |

## Pendiente / decisiones para revisar

- AVIF descartado por ahora (WebP basta; AVIF cuesta más CPU en Railway).
- Logo y portada: solo se validan (se siguen usando en emails y WhatsApp, que necesitan JPG/PNG).
- Fotos de `/guia` y estáticas de `/img`: sin variantes en esta fase.
