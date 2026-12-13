import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { expect, it } from 'vitest';
import {
  generateSharePreview,
  SHARE_PREVIEW,
} from '../src/catalogue/image-processing';
import {
  DEV_IMAGE_ORIGIN,
  LocalImageStore,
} from '../src/catalogue/local-image-store';
import { publicKey } from '../src/catalogue/public-image-key';

it('turns a WebP photo into a 1200x630 JPEG under 300 KB for link previews', async () => {
  const noisy = await sharp(randomBytes(960 * 960 * 3), {
    raw: { width: 960, height: 960, channels: 3 },
  })
    .webp({ quality: 80 })
    .toBuffer();
  const preview = await generateSharePreview(noisy);
  expect(preview).not.toBeNull();
  if (!preview) return;
  expect(preview.length).toBeLessThanOrEqual(SHARE_PREVIEW.maxBytes);
  const meta = await sharp(preview).metadata();
  expect(meta).toMatchObject({ format: 'jpeg', width: 1200, height: 630 });
  await expect(
    generateSharePreview(Buffer.from('not a photo')),
  ).rejects.toThrow();
});

it('only reads back public photos the store itself wrote', async () => {
  const origin = 'https://images.example.ng';
  expect(publicKey(`${origin}/catalogue/a/b/960.webp`, origin)).toBe(
    'catalogue/a/b/960.webp',
  );
  for (const url of [
    'https://elsewhere.example/catalogue/a.webp',
    `${origin}.evil.example/catalogue/a.webp`,
    `${origin}/catalogue/../private/a.webp`,
    `${origin}/catalogue/a.webp?x=1`,
    `${origin}/`,
  ])
    expect(publicKey(url, origin)).toBeNull();

  const dir = await mkdtemp(path.join(tmpdir(), 'lv-share-'));
  try {
    const store = new LocalImageStore(dir, 'http://127.0.0.1:1');
    const url = await store.write(
      'catalogue/lot/photo/960.webp',
      Buffer.from('x'),
    );
    expect(url).toBe(`${DEV_IMAGE_ORIGIN}/catalogue/lot/photo/960.webp`);
    expect(await store.readPublic(url)).toEqual(Buffer.from('x'));
    expect(
      await store.readPublic(`${DEV_IMAGE_ORIGIN}/catalogue/missing.webp`),
    ).toBeNull();
    expect(
      await store.readPublic('https://elsewhere.example/a.webp'),
    ).toBeNull();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
