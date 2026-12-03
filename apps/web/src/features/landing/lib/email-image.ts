/**
 * Outlook does not show WebP and AVIF: those become PNG when they have
 * transparency, else JPEG. Other formats pass through; so does a file the
 * browser cannot read, which the server then refuses.
 */
export async function emailImageFile(file: File): Promise<File> {
  if (file.type !== 'image/webp' && file.type !== 'image/avif') return file;
  const bitmap = await createImageBitmap(file).catch(() => null);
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
