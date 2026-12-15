// Servicio de imágenes: validación al subir y versiones WebP por tamaño (srcset). MÓDULO GENÉRICO: no sabe nada de
// Alayan, solo de una carpeta de originales (uploadsDir) y otra de versiones derivadas (cacheDir).
//
//  · Los ORIGINALES no se tocan nunca: se guardan tal cual en uploadsDir.
//  · Las versiones viven en cacheDir/<ancho>/<archivo>.webp, FUERA de uploadsDir (la copia de seguridad recorre uploadsDir
//    entera) y se pueden borrar sin perder nada: se regeneran solas.
//  · Si Sharp no carga (entorno raro) o una conversión falla, todo sigue funcionando como antes: se valida solo por los
//    primeros bytes y se sirve la original.
const fs = require('node:fs');
const path = require('node:path');

let sharp = null;
let sharpError = null;
try {
  sharp = require('sharp');
  sharp.cache(false);       // sin caché interna: en Railway la memoria es poca y cada foto se procesa una vez
  sharp.concurrency(1);
} catch (e) { sharpError = e.message.split('\n')[0]; }

const FILE_RE = /^[\w.-]{1,120}$/;

function createImageService({
  uploadsDir, cacheDir,
  widths = [480, 960, 1600],      // anchos de las versiones (el front los repite en su srcset)
  quality = 80,                   // calidad WebP de las versiones
  minSide = 32, maxSide = 12000,  // dimensiones admitidas al subir (px)
  maxPixels = 50e6,               // 50 megapíxeles: tope de seguridad contra «bombas» de descompresión
  maxParallel = 2,                // conversiones simultáneas como máximo
  log = console
} = {}) {
  const dims = new Map();         // archivo → [ancho, alto] (de la original, ya con la orientación EXIF aplicada)
  const inflight = new Map();     // clave ancho/archivo → promesa de la conversión en curso
  const warned = new Set();
  let running = 0;
  const waiting = [];

  const slot = async () => {
    if (running >= maxParallel) await new Promise(r => waiting.push(r));
    running++;
  };
  const release = () => { running--; waiting.shift()?.(); };

  const originalPath = file => path.join(uploadsDir, file);
  const variantPath = (file, w) => path.join(cacheDir, String(w), file + '.webp');
  const warnOnce = (key, msg) => { if (!warned.has(key)) { warned.add(key); log.warn?.(msg); } };

  // ---- Validación al subir ----
  // Devuelve { ok: true, width, height, format } o { ok: false, error } (mensaje para el usuario del panel).
  async function validate(buf) {
    if (!sharp) return { ok: true, unchecked: true }; // sin Sharp: queda la comprobación de bytes del servidor
    try {
      const img = sharp(buf, { limitInputPixels: maxPixels, failOn: 'error' });
      const m = await img.metadata();
      if (!['jpeg', 'png', 'webp'].includes(m.format)) return { ok: false, error: 'Formato no válido. Usa JPG, PNG o WebP.' };
      if ((m.pages || 1) > 1) return { ok: false, error: 'No se admiten imágenes animadas.' };
      // Con orientación EXIF 5-8 el ancho y el alto vienen intercambiados
      const swap = m.orientation >= 5;
      const width = swap ? m.height : m.width, height = swap ? m.width : m.height;
      if (!width || !height || width < minSide || height < minSide) return { ok: false, error: `La imagen es demasiado pequeña (mínimo ${minSide} px).` };
      if (width > maxSide || height > maxSide) return { ok: false, error: `La imagen es demasiado grande (máximo ${maxSide} px por lado).` };
      if (width * height > maxPixels) return { ok: false, error: 'La imagen tiene demasiados megapíxeles. Redúcela e inténtalo de nuevo.' };
      // Que se pueda decodificar de verdad (una cabecera válida con datos rotos pasaría los controles anteriores)
      await sharp(buf, { limitInputPixels: maxPixels, failOn: 'error' }).resize(16, 16, { fit: 'inside' }).raw().toBuffer();
      return { ok: true, width, height, format: m.format };
    } catch (e) {
      const tooBig = /pixel limit/i.test(e.message);
      return { ok: false, error: tooBig ? 'La imagen tiene demasiados megapíxeles. Redúcela e inténtalo de nuevo.' : 'El archivo no es una imagen válida o está dañado.' };
    }
  }

  // ---- Dimensiones (para width/height en el HTML y evitar saltos de maquetación) ----
  const dimensions = file => dims.get(file) || null;
  const setDimensions = (file, w, h) => { if (w && h) dims.set(file, [w, h]); };
  async function readDimensions(file) {
    if (!sharp || !FILE_RE.test(file)) return null;
    try {
      const m = await sharp(originalPath(file), { limitInputPixels: maxPixels }).metadata();
      const swap = m.orientation >= 5;
      setDimensions(file, swap ? m.height : m.width, swap ? m.width : m.height);
      return dims.get(file);
    } catch { return null; }
  }

  // ---- Versiones ----
  // Genera cacheDir/<w>/<file>.webp si no existe. Devuelve su ruta, o null si no se pudo (entonces se sirve la original).
  async function ensureVariant(file, w) {
    if (!sharp || !FILE_RE.test(file) || !widths.includes(w)) return null;
    const out = variantPath(file, w);
    if (fs.existsSync(out)) return out;
    const key = `${w}/${file}`;
    if (!inflight.has(key)) {
      inflight.set(key, (async () => {
        await slot();
        try {
          if (fs.existsSync(out)) return out;
          fs.mkdirSync(path.dirname(out), { recursive: true });
          const tmp = `${out}.${process.pid}.${Date.now()}.tmp`;
          await sharp(originalPath(file), { limitInputPixels: maxPixels, failOn: 'error' })
            .rotate()                                                       // aplica la orientación EXIF y la quita (también borra el GPS)
            .resize({ width: w, withoutEnlargement: true })                  // nunca se agranda una foto pequeña
            .webp({ quality, effort: 4 })
            .toFile(tmp);
          fs.renameSync(tmp, out);                                           // atómico: nadie lee una versión a medias
          return out;
        } catch (e) {
          warnOnce(key, `No se pudo optimizar ${file} a ${w}px (${e.message.split('\n')[0]}); se sirve la original`);
          return null;
        } finally { release(); }
      })().finally(() => inflight.delete(key)));
    }
    return inflight.get(key);
  }

  // Genera todas las versiones de un archivo (tras una subida o en el arranque) sin bloquear a nadie
  async function generateAll(file) {
    await readDimensions(file);
    for (const w of widths) await ensureVariant(file, w);
  }

  // Versiones de todo lo ya subido que aún no las tenga (se lanza en segundo plano al arrancar)
  async function warm() {
    if (!sharp) return { files: 0, skipped: true };
    let files = [];
    try { files = fs.readdirSync(uploadsDir).filter(f => FILE_RE.test(f) && /\.(jpe?g|png|webp)$/i.test(f)); } catch { /* carpeta aún sin crear */ }
    for (const f of files) await generateAll(f);
    return { files: files.length };
  }

  function removeVariants(file) {
    dims.delete(file);
    if (!FILE_RE.test(file)) return;
    for (const w of widths) fs.rm(variantPath(file, w), { force: true }, () => {});
  }

  // GET /uploads/w/:width/:file → versión WebP; si no hay manera, la original (nunca una imagen rota)
  function handler() {
    return async (req, res) => {
      const w = Number(req.params.width), file = req.params.file;
      if (!widths.includes(w) || !FILE_RE.test(file) || !fs.existsSync(originalPath(file))) return res.sendStatus(404);
      const out = await ensureVariant(file, w);
      if (out) {
        // Los nombres llevan la hora de subida y no se reutilizan: la versión no cambia nunca
        return res.set('Cache-Control', 'public, max-age=31536000, immutable').type('image/webp').sendFile(out, { dotfiles: 'allow' });
      }
      res.set('Cache-Control', 'public, max-age=300').sendFile(originalPath(file), { dotfiles: 'allow' });
    };
  }

  return {
    available: !!sharp, error: sharpError, widths,
    validate, dimensions, setDimensions, readDimensions, ensureVariant, generateAll, warm, removeVariants, handler
  };
}

module.exports = { createImageService };
