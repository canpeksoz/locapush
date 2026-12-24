/**
 * The shape of the integration content, and the one place it is described.
 *
 * WHY A STRUCTURE AND NOT MARKDOWN. The same content is rendered three ways — a collapsed section
 * in Settings, a full docs page, and a prompt a developer pastes into a coding agent — and a second
 * copy of any of it is the thing this whole feature exists to prevent. Markdown would force a
 * parser on two of those renderings; a structure lets each one decide how to draw a block while the
 * words stay in one file.
 *
 * NO VALUES LIVE IN THE CONTENT. Every project id, bucket URL, tag and locale count is written as a
 * `{{placeholder}}` and substituted at render time from {@link IntegrationValues}. That is what
 * makes the drift test possible: `content.ts` is asserted to contain no bucket name and no project
 * id at all, so a rendered page cannot disagree with the deployment unless the VALUES are wrong,
 * and those come from `@locapush/shared` and the project document.
 */

import type { ProjectPlatform } from '@locapush/shared';

/** One renderable unit. Every renderer must handle every variant; there is no fallback. */
export type Block =
  | { kind: 'prose'; text: string }
  | { kind: 'code'; lang: 'yaml' | 'dart' | 'json' | 'bash' | 'text'; text: string }
  /** An ordered procedure. Rendered `1.` `2.` `3.` everywhere, including in the prompt. */
  | { kind: 'steps'; items: readonly string[] }
  | { kind: 'table'; head: readonly string[]; rows: readonly (readonly string[])[] }
  /** Something that will bite if it is skipped. `warn` is drawn in the destructive colour. */
  | { kind: 'note'; tone: 'warn' | 'info'; text: string };

/**
 * Whether this repo proves what the section says, or only describes it.
 *
 * REQUIRED ON EVERY SECTION, because the reader's next question after "does it work" is "how do you
 * know". `tested-here` must name the test file; `described` is not an admission of doubt, it marks
 * the parts that are a contract for somebody else's code, which no test of ours can reach.
 */
export type Verification =
  { level: 'tested-here'; by: string } | { level: 'described'; why: string };

export interface Section {
  id: string;
  title: string;
  /** The one line shown when the disclosure is closed. A sentence, not a label. */
  summary: string;
  verification: Verification;
  /**
   * Dart identifiers this section names, checked against the package's own barrel and source by
   * `src/test/integration/api-names.test.ts`. A doc that names a function we removed is the same
   * failure as a stale record, so the names are declared rather than scraped out of prose.
   */
  apiRefs?: readonly string[];
  blocks: readonly Block[];
}

export interface PlatformDoc {
  id: ProjectPlatform;
  name: string;
  /** The SDK, as the setup prompt names it. Absent where none exists. */
  sdk?: string;
  /** The first thing a reader sees, before any section. States plainly what exists. */
  intro: string;
  sections: readonly Section[];
}
