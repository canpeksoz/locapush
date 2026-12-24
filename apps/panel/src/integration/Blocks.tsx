/**
 * The content tree drawn as React, shared by the Settings card and the docs page.
 *
 * The SAME tree the prompt renderer walks. That is what makes "the docs cannot drift from the
 * snippet" true by construction rather than by discipline: there is no second place to edit.
 *
 * INLINE CODE IS THE ONLY MARKUP. `\`backticks\`` in prose become a mono span, and nothing else is
 * interpreted — no bold, no links, no lists inside prose. A fuller markdown subset would mean two
 * parsers (this one and the prompt's, which does not parse at all), and every one of them is a
 * place the two renderings can disagree.
 */

import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';
import type { Block, Section } from '@/integration/types';
import { substitute, type IntegrationValues } from '@/integration/values';

/** `code` inside prose, and nothing else. */
function withInlineCode(text: string): ReactNode[] {
  return text.split(/(`[^`]+`)/g).map((part, index) =>
    part.startsWith('`') && part.endsWith('`') && part.length > 2 ? (
      <code key={index} className="bg-muted rounded px-1 py-px font-mono text-[11px]">
        {part.slice(1, -1)}
      </code>
    ) : (
      <span key={index}>{part}</span>
    ),
  );
}

function BlockView({ block, values }: { block: Block; values: IntegrationValues }) {
  const text = (value: string): string => substitute(value, values);

  switch (block.kind) {
    case 'prose':
      return (
        <p className="text-[12px] leading-relaxed text-[#3e3e45]">
          {withInlineCode(text(block.text))}
        </p>
      );

    case 'code':
      return (
        // `overflow-x: auto` rather than wrapping: a wrapped YAML block is a YAML block somebody
        // pastes and cannot use.
        <pre className="bg-code-surface text-code-foreground overflow-x-auto rounded-md px-3 py-2.5 font-mono text-[11.5px] leading-[1.65]">
          {text(block.text)}
        </pre>
      );

    case 'steps':
      return (
        <ol className="flex list-decimal flex-col gap-1.5 pl-5 text-[12px] leading-relaxed text-[#3e3e45]">
          {block.items.map((item, index) => (
            <li key={index}>{withInlineCode(text(item))}</li>
          ))}
        </ol>
      );

    case 'table':
      return (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-[11.5px]">
            <thead>
              <tr className="border-border-hairline border-b">
                {block.head.map((cell) => (
                  <th key={cell} className="text-subtle-foreground py-1.5 pr-3 font-semibold">
                    {cell}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, index) => (
                <tr key={index} className="border-border-hairline border-b last:border-0">
                  {row.map((cell, cellIndex) => (
                    <td key={cellIndex} className="py-1.5 pr-3 align-top leading-relaxed">
                      {withInlineCode(text(cell))}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );

    case 'note':
      return (
        <p
          className={cn(
            'rounded-md px-3 py-2 text-[11.5px] leading-relaxed',
            block.tone === 'warn'
              ? 'text-destructive bg-destructive-tint'
              : 'text-muted-foreground bg-muted',
          )}
        >
          {withInlineCode(text(block.text))}
        </p>
      );
  }
}

/**
 * One section's body, with its verification line first.
 *
 * FIRST, not last, and that is deliberate. "How do you know" is the question a reader has while
 * they are deciding whether to trust the instructions, not after they have followed them.
 */
export function SectionBody({ section, values }: { section: Section; values: IntegrationValues }) {
  return (
    <div className="flex flex-col gap-2.5">
      <p
        className={cn(
          'text-[11px] leading-relaxed',
          section.verification.level === 'tested-here' ? 'text-[#3f7a52]' : 'text-muted-foreground',
        )}
      >
        {section.verification.level === 'tested-here' ? (
          <>
            <span className="font-semibold">Verified in the Locapush repo:</span>{' '}
            {section.verification.by}
          </>
        ) : (
          <>
            <span className="font-semibold">Described, not verified here:</span>{' '}
            {section.verification.why}
          </>
        )}
      </p>
      {section.blocks.map((block, index) => (
        <BlockView key={index} block={block} values={values} />
      ))}
    </div>
  );
}
