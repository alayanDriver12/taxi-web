// Imagen responsive genérica: srcset con variantes WebP del servidor (/uploads/w/<ancho>/<archivo>),
// width/height para evitar saltos de maquetación, carga diferida y respaldo al original si falla la variante.
// Solo las fotos subidas (/uploads/…) tienen variantes; el resto (/img/…) se pinta tal cual.
import { useEffect, useRef, useState } from 'react';

export const IMAGE_WIDTHS = [480, 960, 1600];
const UP_RE = /^\/uploads\/([\w.-]+)$/;

export function variantUrl(src, w) {
  const m = UP_RE.exec(src || '');
  return m ? `/uploads/w/${w}/${m[1]}` : null;
}

export default function ResponsiveImage({ src, alt = '', sizes, dims, priority = false, widths = IMAGE_WIDTHS, defaultWidth = 960, className, ...rest }) {
  const ref = useRef(null);
  const [failed, setFailed] = useState(false);
  const variant = !failed && variantUrl(src, defaultWidth);
  const useSet = !failed && UP_RE.test(src || '');

  // Si el error ocurrió antes de hidratar, onError no se dispara: se comprueba al montar.
  useEffect(() => {
    const el = ref.current;
    if (el && el.complete && el.naturalWidth === 0 && !failed) setFailed(true);
  }, [failed]);

  const [w, h] = dims || [];
  return (
    <img
      ref={ref}
      src={useSet ? variant : src}
      srcSet={useSet ? widths.map(x => `${variantUrl(src, x)} ${x}w`).join(', ') : undefined}
      sizes={useSet ? sizes : undefined}
      alt={alt}
      width={w || undefined}
      height={h || undefined}
      loading={priority ? 'eager' : 'lazy'}
      decoding={priority ? 'sync' : 'async'}
      fetchPriority={priority ? 'high' : undefined}
      onError={() => { if (!failed) setFailed(true); }}
      className={className}
      {...rest}
    />
  );
}
