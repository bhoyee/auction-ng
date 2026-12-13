import sharp from 'sharp';
import { imageRules } from '@auction-ng/shared';
import { BadRequestException } from '@nestjs/common';

export async function generateImages(input: Buffer, contentType: string) {
  if (input.length === 0 || input.length > imageRules.maxUploadBytes)
    throw new BadRequestException('Upload a photo no larger than 8 MB.');
  try {
    const options = {
      limitInputPixels: imageRules.maxPixels,
      failOn: 'warning' as const,
    };
    const metadata = await sharp(input, options).metadata();
    if (
      !['jpeg', 'png', 'webp'].includes(metadata.format ?? '') ||
      contentType !== `image/${metadata.format}` ||
      (metadata.pages ?? 1) !== 1
    )
      throw new Error('Unsupported photo.');
    const display = await sharp(input, options)
      .rotate()
      .resize({
        width: imageRules.displayWidth,
        height: imageRules.displayWidth,
        fit: 'inside',
        withoutEnlargement: true,
      })
      .webp({ quality: 80 })
      .toBuffer({ resolveWithObject: true });
    for (const quality of [75, 60, 45, 30, 20]) {
      const thumbnail = await sharp(input, options)
        .rotate()
        .resize({
          width: imageRules.thumbnailWidth,
          height: imageRules.thumbnailWidth,
          fit: 'inside',
          withoutEnlargement: true,
        })
        .webp({ quality })
        .toBuffer();
      if (thumbnail.length <= imageRules.maxThumbnailBytes)
        return {
          thumbnail,
          display: display.data,
          width: display.info.width,
          height: display.info.height,
        };
    }
  } catch {
    throw new BadRequestException(
      'Use a valid, still JPEG, PNG or WebP photo up to 20 megapixels.',
    );
  }
  throw new BadRequestException(
    'This photo cannot meet the thumbnail size limit. Try a smaller photo.',
  );
}

/**
 * Link-preview picture (owner request 2026-12-13): WhatsApp and Facebook do
 * not reliably show WebP, so shared lot links point at a 1200x630 JPEG made
 * from the first photo, letterboxed on white and kept under 300 KB.
 */
export async function generateSharePreview(input: Buffer) {
  const options = {
    limitInputPixels: imageRules.maxPixels,
    failOn: 'warning' as const,
  };
  for (const quality of [82, 70, 58, 45]) {
    const preview = await sharp(input, options)
      .rotate()
      .resize({
        width: SHARE_PREVIEW.width,
        height: SHARE_PREVIEW.height,
        fit: 'contain',
        background: '#FFFFFF',
      })
      .flatten({ background: '#FFFFFF' })
      .jpeg({ quality, mozjpeg: true })
      .toBuffer();
    if (preview.length <= SHARE_PREVIEW.maxBytes) return preview;
  }
  return null;
}
export const SHARE_PREVIEW = {
  width: 1200,
  height: 630,
  maxBytes: 300_000,
} as const;
