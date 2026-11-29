/**
 * Image limits shared by the API, web and app. Kept free of schema code so
 * client bundles (the home page) can read it without loading validation
 * (2026-11-29); catalogue-schemas re-exports it.
 */
export const imageRules = {
  maxUploadBytes: 8 * 1024 * 1024,
  maxPixels: 20_000_000,
  maxImages: 20,
  thumbnailWidth: 320,
  displayWidth: 960,
  maxThumbnailBytes: 30_000,
  uploadSeconds: 300,
  endingSoonMs: 60 * 60 * 1000,
} as const;
