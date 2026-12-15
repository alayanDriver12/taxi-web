#!/usr/bin/env node
// Genera de una vez las versiones WebP (480/960/1600) de todas las fotos de /data/uploads y muestra
// una tabla «original → versiones». No toca los originales. Uso:
//   node scripts/optimize-images.js [carpeta-uploads] [carpeta-cache]
// Por defecto usa DB_PATH (../uploads y ../uploads-cache junto a la BBDD) o ./data.
const fs = require('node:fs');
const path = require('node:path');
const { createImageService } = require('../lib/images');

const dbPath = process.env.DB_PATH || path.join(__dirname, '..', 'data', 'alayan.db');
const uploadsDir = process.argv[2] || path.join(path.dirname(dbPath), 'uploads');
const cacheDir = process.argv[3] || path.join(path.dirname(dbPath), 'uploads-cache');
const svc = createImageService({ uploadsDir, cacheDir });
const kib = n => (n / 1024).toFixed(0).padStart(7) + ' KiB';

(async () => {
  if (!svc.available) { console.error('Sharp no está disponible:', svc.error); process.exit(1); }
  const files = fs.readdirSync(uploadsDir).filter(f => /\.(jpe?g|png|webp)$/i.test(f)).sort();
  let tot = 0, tot960 = 0;
  console.log('archivo'.padEnd(34), 'original'.padStart(11), '   480 px   ', '   960 px   ', '  1600 px');
  for (const f of files) {
    const size = fs.statSync(path.join(uploadsDir, f)).size;
    await svc.generateAll(f);
    const v = svc.widths.map(w => { try { return fs.statSync(path.join(cacheDir, String(w), f + '.webp')).size; } catch { return null; } });
    console.log(f.slice(0, 33).padEnd(34), kib(size), ...v.map(x => (x == null ? '      —     ' : kib(x))));
    tot += size; tot960 += v[1] ?? size;
  }
  console.log(`\n${files.length} fotos · originales ${(tot / 1048576).toFixed(1)} MiB · versión 960 px ${(tot960 / 1048576).toFixed(1)} MiB`);
})();
