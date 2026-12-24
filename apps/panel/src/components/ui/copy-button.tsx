/**
 * Copy to clipboard, with its failure on screen.
 *
 * Lifted out of `SettingsScreen` when the third copy button arrived. The three states are not
 * decoration: `navigator.clipboard` is absent over plain HTTP and can be refused by permissions
 * policy, and both arrive as a missing object or a rejected promise rather than as anything
 * visible. Saying "Copy failed" is what lets someone select the block by hand instead of pasting
 * whatever was on the clipboard before.
 */

import { useState } from 'react';
import { cn } from '@/lib/utils';

export function CopyButton({
  label,
  text,
  className,
}: {
  /** What it copies, e.g. `Copy`, `Copy setup prompt`. */
  label: string;
  /** Produced on click rather than passed as a string: a long prompt need not be built per render. */
  text: () => string;
  className?: string;
}) {
  const [state, setState] = useState<'idle' | 'done' | 'failed'>('idle');

  return (
    <button
      type="button"
      onClick={() => {
        void navigator.clipboard
          ?.writeText(text())
          .then(() => {
            setState('done');
          })
          .catch(() => {
            setState('failed');
          });
        if (navigator.clipboard === undefined) setState('failed');
      }}
      className={cn(
        'border-input cursor-pointer rounded-md border bg-white px-3 py-1 text-[11.5px] font-semibold text-[#3e3e45]',
        state === 'failed' && 'text-destructive border-[#efd3d1]',
        className,
      )}
    >
      {state === 'idle' ? label : state === 'done' ? 'Copied' : 'Copy failed'}
    </button>
  );
}
