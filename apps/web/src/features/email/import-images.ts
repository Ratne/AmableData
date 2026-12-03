import type { TiptapDocument } from '@amable/email-render';
import type { LandingClient } from '../landing/api/client';
import { imageUrls, replaceImages } from './import-html';

/** Requests at the same time: the images come from other people's servers. */
const PARALLEL = 4;

/** An image written inside the HTML (`data:`) as a file to upload. */
function dataFile(url: string): File | null {
  const match = /^data:(image\/(png|gif|jpeg|webp));base64,([a-z0-9+/=\s]+)$/i.exec(url);
  if (match === null) return null;
  const bytes = Uint8Array.from(atob(match[3]!.replace(/\s/g, '')), (char) => char.charCodeAt(0));
  return new File([bytes], `image.${match[2]!}`, { type: match[1]! });
}

/** Copies the images of an imported email into the media library; those that fail keep their old address. */
export async function copyImages(
  doc: TiptapDocument,
  media: Pick<LandingClient['media'], 'import' | 'upload'>,
  onProgress: (done: number, total: number) => void,
): Promise<{ doc: TiptapDocument; failed: number }> {
  const urls = imageUrls(doc);
  const copied = new Map<string, string>();
  const queue = [...urls];
  let done = 0;
  onProgress(0, urls.length);
  const work = async () => {
    for (let url = queue.shift(); url !== undefined; url = queue.shift()) {
      try {
        const file = url.startsWith('data:') ? dataFile(url) : null;
        copied.set(url, (await (file === null ? media.import(url) : media.upload(file))).url);
      } catch {
        // Counted below: the email still shows the image from its old address.
      }
      done += 1;
      onProgress(done, urls.length);
    }
  };
  await Promise.all(Array.from({ length: PARALLEL }, work));
  return { doc: replaceImages(doc, copied), failed: urls.length - copied.size };
}
