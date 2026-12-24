import React from 'react';

// A picture in avif and webp at its two widths, from { base, q, one, two, height }.
export default function SitePicture({ img, sizes, alt, eager = false }) {
  const q = img.q || '';
  const set = (ext) => `${img.base}.${ext}${q} ${img.one}w, ${img.base}@2x.${ext}${q} ${img.two}w`;
  return (
    <picture>
      <source type="image/avif" srcSet={set('avif')} sizes={sizes} />
      <source type="image/webp" srcSet={set('webp')} sizes={sizes} />
      <img
        src={`${img.base}.webp${q}`}
        width={img.one} height={img.height}
        alt={alt}
        {...(eager ? { fetchPriority: 'high' } : { loading: 'lazy', decoding: 'async' })}
      />
    </picture>
  );
}
