import { NEVER_PUBLISHED_VERSION } from '@locapush/shared';
import { Pill } from '@/components/ui/pill';
import { unpublishedChangesLabel } from '@/project/project-identity';

/**
 * The one pill that says where a project stands, used both on a projects-list card and in the
 * in-project header. It lives in one place because the two must never disagree.
 *
 * Three states, in this precedence:
 *
 * - **`draft`** — never published. This wins over a count on purpose: everything in such a project
 *   is unpublished, so "42 unpublished changes" would be true and tell you nothing, while `draft`
 *   explains why there is no version number beside it.
 * - **`N unpublished changes`** — published, and some keys have moved since. The unit is KEYS
 *   touched, from a `count()` aggregate over `dirty == true`, not individual cell edits.
 * - **`Up to date`** — published and clean. Neutral and dotless, as `2g` draws it.
 */
export function ProjectStatusPill({
  publishedVersion,
  unpublishedCount,
}: {
  publishedVersion: number;
  unpublishedCount: number;
}) {
  if (publishedVersion === NEVER_PUBLISHED_VERSION) {
    return (
      <Pill tone="warning" dot>
        draft
      </Pill>
    );
  }
  if (unpublishedCount > 0) {
    return (
      <Pill tone="warning" dot>
        {unpublishedChangesLabel(unpublishedCount)}
      </Pill>
    );
  }
  return <Pill tone="neutral">Up to date</Pill>;
}
