import { describe, expect, it } from 'vitest';
import { csvBlob, toCsv, UTF8_BOM } from '@/lib/export/csv';
import { CSV_MIME } from '@/lib/export/formats';
import { blobText } from './read-back';

/** The bytes, because the rule under test is about bytes and not about characters. */
function bytesOf(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

describe('the UTF-8 BOM', () => {
  it('is the three bytes EF BB BF, first', async () => {
    // Asserting the character U+FEFF would pass on a file encoded in anything;
    // it is the encoded bytes that make Excel on Windows read the file as UTF-8
    // instead of as the system code page, which is the whole reason it is here.
    const csv = toCsv([['Key', 'tr']]);
    expect(Array.from(bytesOf(csv).slice(0, 3))).toEqual([0xef, 0xbb, 0xbf]);

    const blob = csvBlob(csv);
    const fromBlob = new Uint8Array(await blob.arrayBuffer());
    expect(Array.from(fromBlob.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf]);
  });

  it('is what a naive round trip through cp1252 would destroy', () => {
    // The control for the assertion above: without the BOM the file starts with
    // `K`, so the three-byte check would be measuring nothing if `toCsv` ever
    // stopped writing it.
    const bare = bytesOf('Key,tr');
    expect(Array.from(bare.slice(0, 3))).not.toEqual([0xef, 0xbb, 0xbf]);
  });

  it('is the whole file when there are no rows', () => {
    // An export with nothing in it is still a UTF-8 file, and Excel still has
    // to be told so.
    expect(toCsv([])).toBe(UTF8_BOM);
    expect(Array.from(bytesOf(toCsv([])))).toEqual([0xef, 0xbb, 0xbf]);
  });

  it('appears exactly once, not once per record', () => {
    const csv = toCsv([
      ['Key', 'tr'],
      ['a.one', 'Bir'],
    ]);
    expect(csv.split(UTF8_BOM)).toHaveLength(2);
  });
});

describe('RFC 4180 quoting', () => {
  /** The one record of a one-row file, with the BOM and the trailing CRLF stripped. */
  function record(fields: readonly string[]): string {
    return toCsv([fields]).slice(UTF8_BOM.length, -2);
  }

  it('leaves a plain field alone', () => {
    expect(record(['Bugün', 'اليوم'])).toBe('Bugün,اليوم');
  });

  it('quotes a field containing a comma', () => {
    expect(record(['Good morning, {name}'])).toBe('"Good morning, {name}"');
  });

  it('quotes a field containing a quote, and doubles the quote', () => {
    expect(record(['He said "no"'])).toBe('"He said ""no"""');
  });

  it('quotes a field containing a newline', () => {
    // A translation with a line break is normal -- an onboarding paragraph, a
    // paywall bullet list -- and an unquoted one would end the record early and
    // shift every column after it.
    expect(record(['line one\nline two'])).toBe('"line one\nline two"');
    expect(record(['line one\r\nline two'])).toBe('"line one\r\nline two"');
  });

  it('quotes a field that is only a comma', () => {
    expect(record([','])).toBe('","');
  });

  it('leaves an empty field empty rather than writing two quotes', () => {
    expect(record(['a.one', '', 'Bir'])).toBe('a.one,,Bir');
  });

  it('does not quote a field for a semicolon, an apostrophe or a space', () => {
    // Over-quoting is not harmless: it is what makes a diff of two exports
    // noisy for no reason.
    expect(record(["Bugün; yarın 'da'"])).toBe("Bugün; yarın 'da'");
  });
});

describe('record separators', () => {
  it('separates records with CRLF and ends the file with one', () => {
    const csv = toCsv([
      ['Key', 'tr'],
      ['a.one', 'Bir'],
    ]);
    expect(csv).toBe(`${UTF8_BOM}Key,tr\r\na.one,Bir\r\n`);
  });

  it('writes no bare LF outside a quoted field', () => {
    // A lone LF where a CRLF belongs is what some Windows tooling reads as no
    // separator at all.
    const csv = toCsv([
      ['Key', 'tr'],
      ['a.one', 'Bir'],
      ['a.two', 'İki'],
    ]);
    expect(csv.replaceAll('\r\n', '')).not.toContain('\n');
    expect(csv.match(/\r\n/g)).toHaveLength(3);
  });

  it('ends the file with exactly one CRLF, not a blank final record', () => {
    const csv = toCsv([['Key']]);
    expect(csv.endsWith('\r\n')).toBe(true);
    expect(csv.endsWith('\r\n\r\n')).toBe(false);
  });
});

describe('csvBlob', () => {
  it('carries the CSV mime type with its charset', async () => {
    // `text/csv` with no charset is what makes a browser guess again on the way
    // out, after the BOM was written to stop exactly that.
    const blob = csvBlob(toCsv([['Key']]));
    expect(blob.type).toBe(CSV_MIME);
    expect(CSV_MIME).toContain('charset=utf-8');
    expect(await blobText(blob)).toBe(toCsv([['Key']]));
  });
});
