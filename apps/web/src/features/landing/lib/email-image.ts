/** An SVG drawn at twice its size (sharp on retina screens), within 2000 px. */
async function svgBitmap(file: File): Promise<ImageBitmap | null> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const scale = Math.min(2, 2000 / Math.max(img.naturalWidth || 300, img.naturalHeight || 150));
    const width = Math.round((img.naturalWidth || 300) * scale);
    const height = Math.round((img.naturalHeight || 150) * scale);
    return await createImageBitmap(img, { resizeWidth: width, resizeHeight: height });
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * Outlook does not show WebP and AVIF, and most mail clients no SVG: those
 * become PNG when they have transparency, else JPEG. Other formats pass
 * through; so does a file the browser cannot read, which the server then refuses.
 */
export async function emailImageFile(file: File): Promise<File> {
  if (file.type !== 'image/webp' && file.type !== 'image/avif' && file.type !== 'image/svg+xml') return file;
  const bitmap =
    file.type === 'image/svg+xml' ? await svgBitmap(file) : await createImageBitmap(file).catch(() => null);
  if (bitmap === null) return file;
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const context = canvas.getContext('2d');
  if (context === null) return file;
  context.drawImage(bitmap, 0, 0);
  const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
  let transparent = false;
  for (let i = 3; i < data.length && !transparent; i += 4) transparent = data[i] !== 255;
  const type = transparent ? 'image/png' : 'image/jpeg';
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, 0.9));
  if (blob === null) return file;
  const name = file.name.replace(/\.\w+$/, '');
  return new File([blob], `${name}.${transparent ? 'png' : 'jpg'}`, { type });
}
