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
