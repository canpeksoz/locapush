/**
 * The third rendering: a prompt a developer pastes into their own coding agent.
 *
 * IT IS GENERATED FROM THE SAME TREE AS THE HUMAN DOCS, never written beside them. That is the
 * whole requirement — a hand-written prompt is a second copy of every value and every API name in
 * it, and this project has already shipped one of those: an earlier draft of `docs/m5a-prompt.md`
 * was written from a plan document instead of from the package, and eight of the twelve API names
 * in it did not exist.
 *
 * IT IS WRITTEN THE WAY OUR OWN PROMPTS ARE WRITTEN: what to build, what to measure, what must not
 * be assumed. Three habits from `docs/m5a-prompt.md` are deliberate here:
 *
 *   - **Point at the source, do not restate it.** The prompt names the package README as the API
 *     reference rather than listing methods, because a pointer cannot drift and a list can.
 *   - **Say what is proven and what is described.** Every section carries that distinction already;
 *     the prompt prints it, so an agent knows which claims it may lean on.
 *   - **Name the traps that change the PLAN**, not just the code — the bucket root, the absence of a
 *     rebuild signal.
 *
 * WHAT IT DOES NOT DO is promise the agent anything about the app it is being pasted into. It ends
 * with verification steps and a list of things it must not assume, because the only failure mode
 * worse than a missing instruction is a confident wrong one.
 */

import type { Block, PlatformDoc, Section } from './types';
import { substitute, type IntegrationValues } from './values';

function renderBlock(block: Block): string {
  switch (block.kind) {
    case 'prose':
      return block.text;
    case 'code':
      return `\`\`\`${block.lang}\n${block.text}\n\`\`\``;
    case 'steps':
      return block.items.map((item, index) => `${String(index + 1)}. ${item}`).join('\n');
    case 'table': {
      const line = (cells: readonly string[]): string => `| ${cells.join(' | ')} |`;
      return [
        line(block.head),
        line(block.head.map(() => '---')),
        ...block.rows.map((row) => line(row)),
      ].join('\n');
    }
    case 'note':
      return `**${block.tone === 'warn' ? 'Careful' : 'Note'}:** ${block.text}`;
  }
}

function renderSection(section: Section): string {
  const verification =
    section.verification.level === 'tested-here'
      ? `_Verified in the Locapush repo: ${section.verification.by}._`
      : `_Described, not verified here: ${section.verification.why}._`;

  return [`## ${section.title}`, verification, ...section.blocks.map(renderBlock)].join('\n\n');
}

/**
 * The whole prompt, for one platform and one project.
 *
 * Substitution happens ONCE, at the end, over the assembled text. Doing it per block would mean
 * every future renderer has to remember to do it too; doing it here means a block that forgot its
 * placeholder is the only way a value can go missing, and the content test catches that.
 */
export function renderSetupPrompt(platform: PlatformDoc, values: IntegrationValues): string {
  const head =
    platform.sdk !== undefined
      ? [
          `You are connecting this ${platform.name} app to our translation management system (Locapush), so that UI copy can be changed and published over the air without a store release.`,
          '',
          '**Read these before planning.** The package README is the API reference and is kept correct by the package’s own tests; this prompt deliberately does not restate its methods, because a copy of an API list is a thing that drifts and a pointer is not.',
          '',
          `- Package: ${platform.sdk}.`,
          `- Panel: the Locapush project is \`{{projectId}}\` ({{projectName}}), source locale \`{{sourceLocale}}\`, {{localeCount}} target locales.`,
          `- Bundles are public: \`{{bundleBaseUrl}}\`. This project’s manifest is \`{{manifestUrl}}\`.`,
        ].join('\n')
      : [
          `You are connecting this ${platform.name} app to our translation management system (Locapush), so that UI copy can be changed and published over the air without a store release.`,
          '',
          `**There is no official SDK for ${platform.name}.** You are implementing a client against the wire contract below. It is the same contract our Flutter SDK is held to by tests, so it is specified rather than sketched — but the client is yours to write, and roughly 200 lines of it (an estimate).`,
          '',
          `- Panel: the Locapush project is \`{{projectId}}\` ({{projectName}}), source locale \`{{sourceLocale}}\`, {{localeCount}} target locales.`,
          `- Bundles are public: \`{{bundleBaseUrl}}\`. This project’s manifest is \`{{manifestUrl}}\` — open it before you write anything.`,
        ].join('\n');

  const howToWork = [
    '## How to work',
    '',
    '- Plan first. Produce the plan, list what is unclear, and wait for confirmation before editing.',
    '- **Measure, do not recall.** Anything you believe about the SDK or the bundle format is checkable: the package is on disk and the manifest is one HTTP GET away. Check it.',
    '- **Every claim gets an instrument, and every instrument gets broken once.** Before trusting any check you add, break the thing it watches and confirm it goes red. A check that cannot fail is worse than no check.',
    '- Do not modify anything in the Locapush repo from this session.',
  ].join('\n');

  const verify = [
    '## What must be true when you are done',
    '',
    '1. A string changed in the panel and published appears in the app after a REAL process restart — not a hot restart, not an in-process simulation.',
    '2. A cold start with the network unreachable serves the cached bundle; with the cache deleted as well, it serves the copy shipped in the binary.',
    '3. An RTL locale flips the layout from the value the bundle carries, not from a hardcoded list of languages.',
    '4. A key that exists in no locale renders as the key, never as an empty string or a crash.',
    '',
    '## What must not be assumed',
    '',
    '- That the network is available at startup. It is never on the critical path; load what is on disk and refresh in the background.',
    '- That a publish appears immediately. A verified download applies on the NEXT launch.',
    '- That anything reports back to us. The app does not phone home, so the only way to know which bundle it is on is to print it — see the diagnostic section above.',
    '- That a missing translation is an error. It is a fallback, all the way down to the source locale.',
  ].join('\n');

  const body = [
    head,
    '',
    platform.intro,
    '',
    howToWork,
    '',
    ...platform.sections.map(renderSection),
    '',
    verify,
  ].join('\n\n');

  return substitute(body, values)
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
