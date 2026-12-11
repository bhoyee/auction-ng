// Displayed 180-240px wide (styles.css), so serve right-sized files instead of
// the 600px original, as AVIF where supported (half the size). `lazy` is for
// copies far below the fold (the footer).
const sizes = '(min-width: 1264px) 240px, (min-width: 948px) 19vw, 180px';
const srcSet = (format: 'avif' | 'webp') =>
  `/img/logo-240.${format} 240w, /img/logo-360.${format} 360w, /img/logo-480.${format} 480w, /img/logo.${format} 600w`;

export function BrandLogo({ lazy = false }: { lazy?: boolean }) {
  return (
    <picture className="agn-brand-picture">
      <source type="image/avif" srcSet={srcSet('avif')} sizes={sizes} />
      <img
        className="agn-brand-logo"
        src="/img/logo.webp"
        srcSet={srcSet('webp')}
        sizes={sizes}
        alt="GiddyDeal"
        width={600}
        height={230}
        loading={lazy ? 'lazy' : undefined}
        decoding={lazy ? 'async' : undefined}
      />
    </picture>
  );
}
