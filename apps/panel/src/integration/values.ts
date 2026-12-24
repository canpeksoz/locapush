/**
 * The values every rendering substitutes, and the only place they are assembled.
 *
 * The content tree carries `{{placeholders}}` and no literals. These come from two sources and
 * neither of them is a string typed twice: the deployment facts are `@locapush/shared` constants held to
 * `functions/.env.__FIREBASE_PROJECT_ID__` and to the git tag by tests, and the project facts are the project
 * document the panel is already rendering.
 */

import {
  DEFAULT_BUNDLE_BASE_URL,
  SDK_GIT_REF,
  SDK_GIT_URL,
  SDK_PACKAGE_NAME,
  SDK_PACKAGE_PATH,
  manifestPath,
} from '@locapush/shared';

/**
 * The three project facts the content needs.
 *
 * Narrower than `ProjectDoc` on purpose: a `ProjectDoc` structurally satisfies it, and so does the
 * form state of a project that was created one second ago and has no document loaded yet — which is
 * the post-create step in the New Project dialog, the one place these values exist before the
 * project can be read back.
 */
export interface IntegrationProject {
  name: string;
  sourceLocale: string;
  locales: readonly string[];
}

export interface IntegrationValues {
  projectId: string;
  projectName: string;
  sourceLocale: string;
  localeCount: number;
  bundleBaseUrl: string;
  /** The full manifest URL, because it is the one thing a reader will paste into a browser. */
  manifestUrl: string;
  sdkPackage: string;
  sdkGitUrl: string;
  sdkRef: string;
  sdkPath: string;
}

export function integrationValues(
  projectId: string,
  project: IntegrationProject,
): IntegrationValues {
  return {
    projectId,
    projectName: project.name,
    sourceLocale: project.sourceLocale,
    localeCount: project.locales.length,
    bundleBaseUrl: DEFAULT_BUNDLE_BASE_URL,
    // Built from `manifestPath`, the same function the publisher writes with — not concatenated
    // here, which is how a base URL that already carried `bundles/{id}` would slip through.
    manifestUrl: `${DEFAULT_BUNDLE_BASE_URL}/${manifestPath(projectId)}`,
    sdkPackage: SDK_PACKAGE_NAME,
    sdkGitUrl: SDK_GIT_URL,
    sdkRef: SDK_GIT_REF,
    sdkPath: SDK_PACKAGE_PATH,
  };
}

/** `{{name}}` for every key of {@link IntegrationValues}; anything else is left alone. */
const PLACEHOLDER = /\{\{([a-zA-Z]+)\}\}/g;

/**
 * Substitute values into one string.
 *
 * AN UNKNOWN PLACEHOLDER IS LEFT VERBATIM, not blanked. `{{projectId}}` surviving into rendered
 * output is loud and diagnosable; an empty string where an id should be is a silently wrong
 * instruction, and somebody would paste it. `src/test/integration/content.test.ts` asserts no
 * rendered output contains `{{`, which turns "loud" into "caught".
 */
export function substitute(text: string, values: IntegrationValues): string {
  // Typed as the union the interface actually holds rather than `unknown`: every field is a string
  // or a number, so stringifying one can never produce `[object Object]` — and if a future field
  // could, this line stops compiling instead of quietly rendering that into a prompt somebody
  // pastes.
  const table: Record<string, string | number> = { ...values };
  return text.replace(PLACEHOLDER, (whole, name: string) => {
    const value = table[name];
    return value === undefined ? whole : String(value);
  });
}
