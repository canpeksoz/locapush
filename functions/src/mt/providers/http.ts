/**
 * The two character-based engines talk plain HTTPS, and this is the only place
 * that knows it.
 *
 * WHY `fetch` AND NOT THE VENDOR SDK, for Google in particular. The documented
 * client is `@google-cloud/translate`, which would be the obvious choice and is
 * not usable here: `functions/build.mjs` bundles everything that is not on its
 * `external` list, that list is owned elsewhere, and inlining google-gax — proto
 * loading, dynamic requires, optional native pieces — is exactly the kind of
 * bundle esbuild cannot be trusted to get right without being told. A REST call
 * against a documented JSON shape has no such failure mode, adds no dependency to
 * `functions/package.json` (which Cloud Build installs with npm), and is two
 * dozen lines. DeepL publishes no SDK requirement at all.
 *
 * WHAT THIS FILE IS NOT. It classifies nothing. A status code arrives here and
 * leaves as a {@link HttpStatusError} carrying that number; deciding whether 456
 * means "this engine is out" or 400 means "this cell is wrong" is the provider's,
 * because the answer is different per vendor and the tests that pin it are per
 * vendor too.
 */

/** How long one call may take before it is given up on. Milliseconds. */
const REQUEST_TIMEOUT_MS = 30_000;

/**
 * How much of an error body is kept.
 *
 * An error message can end up on `MtQueueDoc.error`, which a human reads in the
 * panel. A vendor 502 can be a whole HTML page, and a document field is not where
 * one belongs.
 */
const MAX_ERROR_CHARS = 300;

/** A non-2xx answer, with the status the provider classifies on. */
export class HttpStatusError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'HttpStatusError';
    this.status = status;
  }
}

/** Whether a caught value is one of ours, narrowed so `status` can be read. */
export function isHttpStatusError(error: unknown): error is HttpStatusError {
  return error instanceof HttpStatusError;
}

/** One request. `describeError` pulls the vendor's own message out of its error body. */
export interface JsonRequest {
  method: 'GET' | 'POST';
  headers: Record<string, string>;
  /** Already serialised; `undefined` for a GET. */
  body?: string;
  /** Reads the vendor's message out of a parsed error body, if it can. */
  describeError: (body: unknown) => string | undefined;
}

function truncate(text: string): string {
  const collapsed = text.replace(/\s+/g, ' ').trim();
  return collapsed.length <= MAX_ERROR_CHARS
    ? collapsed
    : `${collapsed.slice(0, MAX_ERROR_CHARS)}…`;
}

/**
 * Call a JSON endpoint and return the parsed body, or throw
 * {@link HttpStatusError}.
 *
 * THE BODY IS READ AS TEXT FIRST, on both paths. A 502 from a load balancer is
 * HTML, and `response.json()` on it throws a SyntaxError whose message says
 * nothing about the status — which is the one fact the caller needs to decide
 * whether to fall through to the next engine. Reading text and parsing after
 * keeps the status attached to whatever came back.
 */
export async function requestJson(url: string, request: JsonRequest): Promise<unknown> {
  const response = await fetch(url, {
    method: request.method,
    headers: request.headers,
    ...(request.body === undefined ? {} : { body: request.body }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  const text = await response.text();
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = undefined;
  }

  if (!response.ok) {
    const described = parsed === undefined ? undefined : request.describeError(parsed);
    throw new HttpStatusError(response.status, truncate(described ?? text));
  }
  if (parsed === undefined) {
    throw new HttpStatusError(response.status, `answer was not JSON: ${truncate(text)}`);
  }
  return parsed;
}

/** Read a string property off an unknown body without reaching for `any`. */
export function stringField(body: unknown, key: string): string | undefined {
  if (typeof body !== 'object' || body === null) return undefined;
  const value = (body as Record<string, unknown>)[key];
  return typeof value === 'string' ? value : undefined;
}

/** Read an object property off an unknown body without reaching for `any`. */
export function objectField(body: unknown, key: string): unknown {
  if (typeof body !== 'object' || body === null) return undefined;
  return (body as Record<string, unknown>)[key];
}

/** Read an array property off an unknown body without reaching for `any`. */
export function arrayField(body: unknown, key: string): unknown[] | undefined {
  const value = objectField(body, key);
  return Array.isArray(value) ? value : undefined;
}
