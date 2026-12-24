/**
 * Reading an export back out of the Blob it was written into.
 *
 * Not collected by vitest (no `.test.ts` suffix). Both helpers exist because
 * the obvious call is the wrong one:
 *
 * - `Blob.text()` decodes UTF-8 *and strips a leading BOM*, per the encoding
 *   standard. Measured here: it turned an assertion about the CSV's byte-order
 *   mark into an assertion that the mark was absent. Every byte of the file has
 *   to come back, so the bytes are decoded with `ignoreBOM`.
 * - `JSZip.loadAsync` is handed an ArrayBuffer rather than the Blob, so reading
 *   a zip back does not depend on jsdom's FileReader.
 */

import JSZip from 'jszip';

/** The blob's text with nothing removed, BOM included. */
export async function blobText(blob: Blob): Promise<string> {
  return new TextDecoder('utf-8', { ignoreBOM: true }).decode(await blob.arrayBuffer());
}

/** The zip's entries, name to text, read back with the library that wrote it. */
export async function zipEntries(blob: Blob): Promise<Record<string, string>> {
  const zip = await JSZip.loadAsync(await blob.arrayBuffer());
  const out: Record<string, string> = {};
  await Promise.all(
    Object.keys(zip.files).map(async (name) => {
      out[name] = await zip.files[name]!.async('string');
    }),
  );
  return out;
}

/** JSON.parse types as `any`; naming the shape once keeps the tests typed. */
export function parseObject(text: string): Record<string, unknown> {
  return JSON.parse(text) as Record<string, unknown>;
}
