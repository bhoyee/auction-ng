import { SUPPORT_PDF_MAX_BYTES } from '@auction-ng/shared/support-composer';

// Files for support chat (part 2b, 2026-12-06): photos are shrunk in the
// browser before upload; PDFs are read as they are and checked again on the
// server.

/** A photo as a JPEG small enough to send (the server re-encodes it). */
export async function compressSupportImage(
  file: File,
): Promise<{ mime: 'image/jpeg'; data: string }> {
  if (
    !['image/png', 'image/jpeg', 'image/webp'].includes(file.type) ||
    file.size > 10_000_000
  )
    throw Error('Choose a JPEG, PNG or WebP image smaller than 10 MB.');
  const bitmap = await createImageBitmap(file);
  try {
    const scale = Math.min(1, 1400 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext('2d');
    if (!context) throw Error('Image processing unavailable');
    context.fillStyle = 'white';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    for (const quality of [0.8, 0.6, 0.4]) {
      const data = canvas.toDataURL('image/jpeg', quality).split(',')[1];
      if (data && data.length <= 390000) return { mime: 'image/jpeg', data };
    }
    throw Error('This image is too detailed. Crop it and try again.');
  } finally {
    bitmap.close();
  }
}

/** A PDF as base64. Under 5 MB; the server checks what is inside. */
export async function readSupportPdf(
  file: File,
): Promise<{ mime: 'application/pdf'; name: string; data: string }> {
  if (file.type !== 'application/pdf' && !/\.pdf$/i.test(file.name))
    throw Error('Choose a PDF file.');
  if (file.size > SUPPORT_PDF_MAX_BYTES)
    throw Error('Choose a PDF smaller than 5 MB.');
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (String.fromCharCode(...bytes.subarray(0, 5)) !== '%PDF-')
    throw Error('This file isn’t a PDF. Choose another file.');
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  const name =
    [...file.name]
      .map((c) => (c.charCodeAt(0) < 32 || '\\/:*?"<>|'.includes(c) ? ' ' : c))
      .join('')
      .trim()
      .slice(0, 120) || 'document.pdf';
  return { mime: 'application/pdf', name, data: btoa(binary) };
}

/** Save a file the browser was given, without opening it. */
export function saveSupportFile(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.rel = 'noopener';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
