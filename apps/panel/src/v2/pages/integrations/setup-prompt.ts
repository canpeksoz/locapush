/**
 * The "Copy setup prompt for AI" text for the redesigned Integrations page.
 *
 * It is the existing prompt (`integration/render-prompt.ts`, over the one content tree in
 * `integration/content.ts`) with the INTERNAL material taken out, as the brief asks (3.1,
 * Integrations: "keep the existing Copy AI setup prompt text but strip internal repo references").
 * What goes:
 *
 * - every "Verified in the Locapush repo: <test file>" / "Described, not verified here" line, which
 *   names our own test files;
 * - the "do not modify anything in the Locapush repo" instruction, which only makes sense to us.
 *
 * What stays is everything an app developer's coding agent needs: the dependency lines, `init`,
 * reading strings, the diagnostic, the checks, and the wire contract. The content tree itself is
 * not edited, so the old UI's Integration tab is unchanged.
 */

import type { PlatformDoc } from '@/integration/types';
import { renderSetupPrompt } from '@/integration/render-prompt';
import type { IntegrationValues } from '@/integration/values';

export function renderCustomerSetupPrompt(
  platform: PlatformDoc,
  values: IntegrationValues,
): string {
  return renderSetupPrompt(platform, values)
    .split('\n')
    .filter((line) => !/^_(Verified in the Locapush repo|Described, not verified here):/.test(line))
    .filter((line) => !/Locapush repo/.test(line))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
