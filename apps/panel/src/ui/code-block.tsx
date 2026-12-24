import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Tabs as TabsPrimitive } from 'radix-ui';
import { cn } from '@/lib/utils';

export interface CodeFile {
  /** Tab label, e.g. "pubspec.yaml". */
  name: string;
  /** Exact text; this is what Copy puts on the clipboard. */
  code: string;
  /** Optional highlighted rendering of `code`. Copy always uses `code`. */
  children?: ReactNode;
}

export interface CodeBlockProps {
  files: readonly CodeFile[];
  /** Name of the file shown first. */
  defaultFile?: string;
  /** Accessible name for the tab list when there is more than one file. */
  label?: string;
  className?: string;
  /** Injected for tests; defaults to `navigator.clipboard.writeText`. */
  copy?: (text: string) => Promise<void>;
}

function defaultCopy(text: string): Promise<void> {
  if (!navigator.clipboard) return Promise.reject(new Error('Clipboard unavailable'));
  return navigator.clipboard.writeText(text);
}

/**
 * Guideline row "Code block": a dark surface in BOTH themes (the `--code-*`
 * tokens do not change with the theme), file tabs when there is more than
 * one file, and a Copy button that copies the visible file and says so.
 */
export function CodeBlock({
  files,
  defaultFile,
  label = 'Files',
  className,
  copy = defaultCopy,
}: CodeBlockProps) {
  const [current, setCurrent] = useState(defaultFile ?? files[0]?.name ?? '');
  const [copied, setCopied] = useState<'idle' | 'copied' | 'failed'>('idle');
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const file = files.find(({ name }) => name === current) ?? files[0];
  if (!file) return null;

  async function handleCopy() {
    if (!file) return;
    try {
      await copy(file.code);
      setCopied('copied');
    } catch {
      setCopied('failed');
    }
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setCopied('idle'), 2000);
  }

  // tabIndex: a block that scrolls sideways must be reachable by keyboard to be scrolled at all
  // (axe scrollable-region-focusable, serious; found by e2e/v2-pages.spec.ts on Integrations).
  const pre = (body: CodeFile) => (
    <pre
      tabIndex={0}
      className="focus-visible:ring-ring/30 text-code-foreground m-0 overflow-x-auto px-4 py-3.5 font-mono text-[12px] leading-5 whitespace-pre outline-none focus-visible:ring-[3px]"
    >
      <code>{body.children ?? body.code}</code>
    </pre>
  );

  return (
    <div
      data-slot="code-block"
      className={cn(
        'border-code-border bg-code-surface text-code-foreground rounded-card overflow-hidden border',
        className,
      )}
    >
      <TabsPrimitive.Root value={file.name} onValueChange={setCurrent}>
        <div className="border-code-border flex items-center justify-between gap-2 border-b pr-2 pl-1">
          {files.length > 1 ? (
            <TabsPrimitive.List aria-label={label} className="flex font-mono text-[12px]">
              {files.map(({ name }) => (
                <TabsPrimitive.Trigger
                  key={name}
                  value={name}
                  className={cn(
                    'text-code-muted -mb-px border-b-2 border-transparent px-2.5 py-2 outline-none',
                    'hover:text-code-foreground focus-visible:ring-code-tab-active focus-visible:ring-2 focus-visible:ring-inset',
                    'data-[state=active]:border-code-tab-active data-[state=active]:text-code-foreground',
                  )}
                >
                  {name}
                </TabsPrimitive.Trigger>
              ))}
            </TabsPrimitive.List>
          ) : (
            <span className="text-code-muted px-2.5 py-2 font-mono text-[12px]">{file.name}</span>
          )}
          <button
            type="button"
            onClick={() => void handleCopy()}
            aria-label={`Copy ${file.name}`}
            className="border-code-border-strong text-code-foreground focus-visible:ring-code-tab-active rounded-control h-[26px] shrink-0 border bg-transparent px-2 text-[12px] font-medium outline-none hover:bg-white/5 focus-visible:ring-2"
          >
            {copied === 'copied' ? 'Copied' : copied === 'failed' ? 'Copy failed' : 'Copy'}
          </button>
          <span role="status" className="sr-only">
            {copied === 'copied' ? `${file.name} copied` : copied === 'failed' ? 'Copy failed' : ''}
          </span>
        </div>
        {files.length > 1
          ? files.map((body) => (
              <TabsPrimitive.Content key={body.name} value={body.name} className="outline-none">
                {pre(body)}
              </TabsPrimitive.Content>
            ))
          : pre(file)}
      </TabsPrimitive.Root>
    </div>
  );
}
