/**
 * Fetch a live bundle the way the Flutter SDK does: plain HTTP, no credentials, the manifest first,
 * then each locale file at `{root}/bundles/{projectId}/{entry.path}` (`wire.dart`).
 *
 * `root` is the bucket root an app is configured with: the Storage emulator's in the emulator
 * specs (`support/emulator.ts`), `DEFAULT_BUNDLE_BASE_URL` against production.
 */
import { manifestPath, type BundleManifest, type LocaleBundle } from '@locapush/shared';

export async function fetchBundle(
  root: string,
  projectId: string,
  only?: readonly string[],
): Promise<{ manifest: BundleManifest; locales: Record<string, LocaleBundle> }> {
  const manifestResponse = await fetch(`${root}/${manifestPath(projectId)}`);
  if (!manifestResponse.ok) throw new Error(`manifest: HTTP ${String(manifestResponse.status)}`);
  const manifest = (await manifestResponse.json()) as BundleManifest;
  const locales: Record<string, LocaleBundle> = {};
  for (const [locale, entry] of Object.entries(manifest.locales)) {
    if (only !== undefined && !only.includes(locale)) continue;
    const response = await fetch(`${root}/bundles/${projectId}/${entry.path}`);
    if (!response.ok) throw new Error(`${locale}: HTTP ${String(response.status)}`);
    locales[locale] = (await response.json()) as LocaleBundle;
  }
  return { manifest, locales };
}
