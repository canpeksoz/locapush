/**
 * The content tree, and the values it may not contain.
 *
 * WHAT THIS DEFENDS. Three renderings read one tree: the Settings card, the Integration tab, and
 * the prompt a developer pastes into a coding agent. They cannot disagree with each other by
 * construction — there is only one tree — but all three could disagree with the DEPLOYMENT, in
 * exactly one way: by carrying a literal instead of a placeholder. A bucket name typed into
 * `content.ts` would survive every rename of the real one, and the first person to notice would be
 * an app getting 404s.
 *
 * So the test reads the content SOURCE off disk and asserts the absence of every literal that has a
 * constant, then renders each platform's prompt and asserts the presence of the substituted values.
 * Absence and presence together: either alone passes for the wrong reason.
 */

import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_BUNDLE_BASE_URL, PRODUCTION_PROJECT_ID } from '@locapush/shared';
import { SDK_GIT_REF, SDK_GIT_TRANSPORTS, SDK_GIT_URL } from '@locapush/shared';
import { PLATFORMS, platformDoc } from '@/integration/content';
import { sdkSnippetLines, snippetText } from '@/routes/settings/sdk-snippet';
import { renderSetupPrompt } from '@/integration/render-prompt';
import { integrationValues } from '@/integration/values';

/**
 * Resolved from the panel package root, not from `import.meta.url`.
 *
 * `allowed-domain.test.ts` uses `import.meta.url` and is right to: it runs under a plain node
 * vitest. This suite runs under VITE, which hands modules a non-`file:` URL, and
 * `fileURLToPath` throws on it — measured, not guessed. Vitest sets the panel package as the
 * process root, which is the stable anchor available here.
 */
const PANEL_ROOT = process.cwd();
const CONTENT_PATH = resolve(PANEL_ROOT, 'src/integration/content.ts');
const REPO_ROOT = resolve(PANEL_ROOT, '../..');

const VALUES = integrationValues('prj_test_9f2', {
  name: 'Loop — Habit Tracker',
  sourceLocale: 'en',
  locales: ['tr', 'ar', 'de'],
});

describe('the content source carries no values of its own', () => {
  it('was read, and is the file it claims to be', () => {
    // Control 1. An empty read would make every absence assertion below vacuous.
    const source = readFileSync(CONTENT_PATH, 'utf8');
    expect(source).toContain('FLUTTER_SECTIONS');
    expect(source).toContain('CONTRACT_SECTIONS');
    expect(source.length).toBeGreaterThan(4000);
  });

  it('contains no bucket, host, tag or project id — only placeholders', () => {
    const source = readFileSync(CONTENT_PATH, 'utf8');

    for (const literal of [
      'storage.googleapis.com',
      PRODUCTION_PROJECT_ID,
      'firebasestorage.app',
      'sdk-v0.',
      'github.com',
    ]) {
      expect(
        source,
        `${literal} is written into content.ts instead of being substituted`,
      ).not.toContain(literal);
    }
    // Control 2: the placeholders it uses instead are really there, so "no literals" cannot be
    // passing because the content says nothing at all.
    expect(source).toContain('{{bundleBaseUrl}}');
    expect(source).toContain('{{projectId}}');
    expect(source).toContain('{{sdkRef}}');
  });
});

describe('every rendered prompt carries the deployment’s own values', () => {
  for (const platform of PLATFORMS) {
    it(`${platform.name}: substitutes the values and leaves no placeholder behind`, () => {
      const prompt = renderSetupPrompt(platform, VALUES);

      expect(prompt).toContain('prj_test_9f2');
      expect(prompt).toContain(DEFAULT_BUNDLE_BASE_URL);
      // The manifest URL is built through `manifestPath`, so this also pins the path shape a
      // reader would paste into a browser.
      expect(prompt).toContain(`${DEFAULT_BUNDLE_BASE_URL}/bundles/prj_test_9f2/manifest.json`);
      // An unsubstituted placeholder survives verbatim by design; this is where that becomes
      // caught rather than merely loud.
      expect(prompt, 'an unsubstituted placeholder reached the output').not.toContain('{{');
      // And nothing anywhere may name the private default bucket.
      expect(prompt).not.toContain('firebasestorage.app');
    });
  }

  it('only the Flutter prompt offers the pub dependency; the others say what exists', () => {
    // THE CONTROL for platform honesty. A rendering that quietly gave every platform the Flutter
    // setup would pass every assertion above.
    const flutter = renderSetupPrompt(platformDoc('flutter'), VALUES);
    expect(flutter).toContain(SDK_GIT_URL);
    expect(flutter).toContain(SDK_GIT_REF);
    expect(flutter).not.toContain('no official SDK');

    // iOS has an SDK whose guide is its own README, and that README is where the prompt points.
    const ios = renderSetupPrompt(platformDoc('ios'), VALUES);
    expect(ios).toContain('`LocapushKit`');
    expect(ios).toContain('packages/locapush_swift');
    expect(ios).not.toContain('no official SDK');
    expect(existsSync(resolve(REPO_ROOT, 'packages/locapush_swift/README.md'))).toBe(true);

    for (const id of ['android', 'react_native']) {
      const prompt = renderSetupPrompt(platformDoc(id), VALUES);
      expect(prompt).not.toContain(SDK_GIT_URL);
      expect(prompt).toContain('There is no official SDK');
    }
    for (const id of ['ios', 'android', 'react_native']) {
      const prompt = renderSetupPrompt(platformDoc(id), VALUES);
      expect(prompt, `${id} was handed the Flutter dependency`).not.toContain(SDK_GIT_REF);
      // The contract is what it gets instead, and the hash rule is the part most often guessed.
      expect(prompt).toContain('truncated to the FIRST 8 characters');
    }
  });

  it('says of every section whether this repo proves it', () => {
    // The reader's next question after "does it work" is "how do you know". Each section answers
    // it, and the answer is required by the type rather than left to discipline.
    for (const platform of PLATFORMS) {
      const prompt = renderSetupPrompt(platform, VALUES);
      const claimed = platform.sections.filter(
        (section) => section.verification.level === 'tested-here',
      ).length;
      const described = platform.sections.length - claimed;

      expect(claimed).toBeGreaterThan(0);
      expect(prompt.split('_Verified in the Locapush repo:').length - 1).toBe(claimed);
      expect(prompt.split('_Described, not verified here:').length - 1).toBe(described);
    }
  });

  it('names a test file that exists for every tested-here claim', () => {
    /*
     * A verification line is a claim like any other. "Verified in the Locapush repo:
     * packages/locapush_flutter/test/locapush_test.dart" is worth nothing if that file was renamed — it would
     * read exactly as convincingly.
     */
    for (const platform of PLATFORMS) {
      for (const section of platform.sections) {
        if (section.verification.level !== 'tested-here') continue;
        const path = section.verification.by.split(' ')[0] ?? '';
        expect(path, `${section.id} names no path`).toMatch(/\.(ts|dart)$/);
        expect(
          () => readFileSync(resolve(REPO_ROOT, path), 'utf8'),
          `${section.id} names ${path}, which does not exist`,
        ).not.toThrow();
      }
    }
  });
});

describe('all three renderings come from the one constant', () => {
  /**
   * THE ASSERTION THE PIN TEST'S SCOPE NOTE ASSUMED EXISTED.
   *
   * `sdk-pin.test.ts` compares only `owner/name` and says so, because a checkout's remote may be
   * HTTPS while the docs print SSH. That is correct — and it left "which transport do we tell
   * people to use" measured by nothing, which is how the panel came to print an SSH URL on a
   * machine with no `~/.ssh` at all. That file now checks the constant is a transport we have
   * resolved; this one checks that every surface a reader sees renders FROM it.
   *
   * Three surfaces, one value: the Settings snippet, the docs page, and the AI prompt. A second
   * spelling anywhere is a reader sent somewhere we have never been.
   */
  const RENDERINGS: readonly [string, () => string][] = [
    [
      'settings snippet',
      () => snippetText(sdkSnippetLines({ projectId: 'prj_x', sourceLocale: 'en' })),
    ],
    ['flutter prompt', () => renderSetupPrompt(platformDoc('flutter'), VALUES)],
  ];

  it.each(RENDERINGS)('%s prints the shared URL and no other spelling of it', (_name, render) => {
    const text = render();

    expect(text).toContain(SDK_GIT_URL);
    expect(text).toContain(SDK_GIT_REF);

    // The other transport must not appear at all: the product ruling is that a copy-paste snippet
    // exists to be used rather than chosen from.
    const [ssh] = SDK_GIT_TRANSPORTS.filter((url) => url !== SDK_GIT_URL);
    expect(ssh).toBeDefined();
    expect(text).not.toContain(ssh ?? '\u0000');
  });

  it('puts the dependency the reader pastes in a fenced block', () => {
    const prompt = renderSetupPrompt(platformDoc('flutter'), VALUES);
    const fenced = prompt
      .split('```')
      .filter((_part, index) => index % 2 === 1)
      .join('\n');
    expect(fenced).toContain(SDK_GIT_URL);
    // No `git ls-remote` preflight any more (copy ruling 2026-11-09): `pub get` is the check.
    expect(prompt).not.toContain('ls-remote');
  });

  it.each(RENDERINGS)(
    '%s asks for no credential, because the repository is public',
    (_n, render) => {
      expect(render()).not.toMatch(/private repo|credential|access token|deploy key/i);
    },
  );
});
