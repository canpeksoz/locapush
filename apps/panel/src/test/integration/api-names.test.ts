/**
 * Every Dart name the integration docs mention must exist in the package, and be EXPORTED.
 *
 * WHY THIS EXISTS, and it is not hypothetical. `docs/m5a-prompt.md` records it in its own header:
 * an earlier draft of that prompt was written from a plan document rather than from the package,
 * and **eight of the twelve API names in it did not exist**. A doc that names a function we removed
 * fails exactly like a stale record — it is read with the same trust as the code, and the reader
 * discovers the truth from a compiler error they have no reason to connect to the doc.
 *
 * THE INSTRUMENT IS `allowed-domain.test.ts`'s, pointed at Dart: read the foreign source off disk,
 * extract with a narrow rule whose exhaustiveness is argued, prove the extractor is SENSITIVE by
 * feeding it a foreign fragment, and assert the count before the value.
 *
 * EXPORTED, NOT MERELY DECLARED, is the distinction that matters and the reason this reads the
 * barrel rather than grepping `lib/`. `bundleRootUrl` is declared in `wire.dart` and is NOT in
 * `locapush_flutter.dart`'s export list — the package's own README documents it anyway, which is a bug
 * filed against the next tag. A consuming app cannot call it. A doc that named it would be telling
 * someone to write code that does not compile.
 */

import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PLATFORMS } from '@/integration/content';

/** See `content.test.ts` for why this is `process.cwd()` and not `import.meta.url`. */
const PACKAGE_ROOT = resolve(process.cwd(), '../../packages/locapush_flutter');
const BARREL = join(PACKAGE_ROOT, 'lib/locapush_flutter.dart');

/**
 * Every name in a `show` clause of the barrel.
 *
 * `export '…' show A, B;` is the ONLY way a symbol leaves this package — every line of
 * `locapush_flutter.dart` carries a `show`, so enumerating them enumerates the public API exactly. A
 * bare `export` with no `show` would make that false, and would also make this extractor return
 * nothing for that line, which the count control below would catch.
 */
const SHOW_CLAUSE = /export\s+'[^']+'\s+show\s+([^;]+);/g;

function exportedNames(barrelSource: string): string[] {
  return [...barrelSource.matchAll(SHOW_CLAUSE)].flatMap((match) =>
    (match[1] ?? '')
      .split(',')
      .map((name) => name.trim())
      .filter((name) => name !== ''),
  );
}

/** Every `lib/src/*.dart`, concatenated; members are looked up here. */
function packageSource(): string {
  const dir = join(PACKAGE_ROOT, 'lib/src');
  return readdirSync(dir)
    .filter((name) => name.endsWith('.dart'))
    .map((name) => readFileSync(join(dir, name), 'utf8'))
    .join('\n');
}

/**
 * Is `name` DECLARED as a method or getter in this source?
 *
 * Two patterns, and the second is deliberately anchored to the start of a line with a return type
 * in front of it. A looser `name\s*\(` would match a CALL — `Locapush.instance.tr(...)` appears inside
 * the package — and a checker that accepted call sites would pass for a method that had been
 * deleted everywhere except its own usages.
 */
function declares(source: string, name: string): boolean {
  const getter = new RegExp(`\\bget\\s+${name}\\b`);
  const method = new RegExp(
    `^\\s*(?:@\\w+\\s+)*(?:static\\s+)?[\\w<>,?\\s\\[\\]]+\\s${name}\\s*\\(`,
    'm',
  );
  return getter.test(source) || method.test(source);
}

/** Every `apiRefs` entry in the content tree, with the section that claimed it. */
function declaredRefs(): { section: string; ref: string }[] {
  const seen = new Set<string>();
  const refs: { section: string; ref: string }[] = [];
  for (const platform of PLATFORMS) {
    for (const section of platform.sections) {
      for (const ref of section.apiRefs ?? []) {
        const key = `${section.id}:${ref}`;
        if (seen.has(key)) continue;
        seen.add(key);
        refs.push({ section: section.id, ref });
      }
    }
  }
  return refs;
}

describe('the extractor itself', () => {
  it('reads a barrel that is really there', () => {
    // Control 1.
    const source = readFileSync(BARREL, 'utf8');
    expect(source).toContain("export 'src/locapush.dart'");
    expect(source).toContain('show');
    expect(source.length).toBeGreaterThan(400);
  });

  it('returns what the SOURCE says, not what the docs say', () => {
    // Control 2, the important one: an extractor that echoed the content tree would make every
    // assertion below unfalsifiable.
    const foreign = exportedNames("export 'src/x.dart' show Alpha, Beta;");
    expect(foreign).toEqual(['Alpha', 'Beta']);
    expect(foreign).not.toContain('Locapush');
  });

  it('finds nothing in a file that exports nothing', () => {
    expect(exportedNames('library;\nconst int x = 1;')).toEqual([]);
    // An export WITHOUT a show clause exports everything and is not enumerable — it must not be
    // silently read as exporting nothing in a way that looks like agreement.
    expect(exportedNames("export 'src/x.dart';")).toEqual([]);
  });

  it('tells a declaration from a call, which is the whole risk', () => {
    expect(declares('  String tr(String key) => key;', 'tr')).toBe(true);
    expect(declares('  int get version => _v;', 'version')).toBe(true);
    expect(
      declares('  static Future<Locapush> init({required String projectId}) async {', 'init'),
    ).toBe(true);
    // A call site must NOT count. This is the false pass the anchoring exists to prevent.
    expect(declares('    final x = Locapush.instance.tr(key);', 'tr')).toBe(false);
    expect(declares('  const a = 1;', 'nowhere')).toBe(false);
  });
});

describe('every API name the docs mention', () => {
  const exported = exportedNames(readFileSync(BARREL, 'utf8'));
  const source = packageSource();
  const refs = declaredRefs();

  it('has an export list and a set of claims to check against it', () => {
    // Control 3: counts before values. An empty barrel or an empty ref list would make the loop
    // below pass while measuring nothing.
    expect(exported.length, `no exports extracted from ${BARREL}`).toBeGreaterThan(20);
    expect(exported).toContain('Locapush');
    expect(refs.length, 'the content tree declares no apiRefs at all').toBeGreaterThan(8);
    expect(source.length).toBeGreaterThan(10_000);
  });

  it.each(refs)('$section names $ref, and the package exports it', ({ ref }) => {
    const [type, member] = ref.split('.');
    expect(type).toBeDefined();
    if (type === undefined) return;

    expect(exported, `${type} is not exported from locapush_flutter.dart`).toContain(type);
    if (member !== undefined) {
      expect(
        declares(source, member),
        `${type}.${member} is not declared in packages/locapush_flutter/lib/src`,
      ).toBe(true);
    }
  });

  it('would fail on a name that does not exist', () => {
    // THE SELF-TEST. Every assertion above is of the form "this passes"; this one proves the
    // checker can say no, which is the only reason the others mean anything.
    expect(exported).not.toContain('LocapushThingThatWasRemoved');
    expect(declares(source, 'thingThatWasRemoved')).toBe(false);
    // And the specific trap this file's header names: declared, but not exported.
    expect(declares(source, 'bundleRootUrl')).toBe(true);
    expect(exported).not.toContain('bundleRootUrl');
  });
});
