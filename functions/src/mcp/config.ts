/**
 * Fixed values of the MCP connector (`docs/mcp-design.md`). Pure: no Firebase import, so the unit
 * tests read it directly.
 */

/** Access token life. */
export const ACCESS_TOKEN_MS = 60 * 60 * 1000;
/** Refresh token life when unused; every use rotates it. */
export const REFRESH_TOKEN_MS = 30 * 24 * 60 * 60 * 1000;
/** A grant ends this long after the person approved it, whatever the rotation. */
export const GRANT_MAX_MS = 90 * 24 * 60 * 60 * 1000;
/** A pending authorize request, and its one-time code. */
export const REQUEST_MS = 10 * 60 * 1000;
/** A registered client with no grant is deleted (TTL policy on `expiresAt`) after this. */
export const CLIENT_IDLE_MS = 30 * 24 * 60 * 60 * 1000;

/** Section 9: only inside `mcp-{uid}` spaces. */
export const SPACE_LIMITS = {
  apps: 3,
  keysPerApp: 5_000,
  languagesPerApp: 30,
  publishesPerAppPerDay: 10,
  /** Rollbacks included: each one writes a new version to the public bucket. */
  releasesPerAppPerDay: 20,
} as const;

/** Section 9: one person's tool calls and the strings they send, over all their apps. */
export const PERSON_LIMITS = { callsPerDay: 2_000, stringsPerDay: 100_000 } as const;

/** Section 9: everywhere. */
export const CHARS_PER_STRING = 2_000;
export const STRINGS_PER_CALL = 500;
export const UNTRANSLATED_PAGE_MAX = 500;
/**
 * One `get_untranslated` reply stops near this many characters, whatever `limit` asks for. Claude Code
 * cuts a tool result at 25,000 tokens, and Chinese or Japanese text is about one token a character.
 */
export const UNTRANSLATED_REPLY_CHARS = 20_000;
/** One Firestore transaction holds at most this many keys and writes (8.4 step 3). */
export const KEYS_PER_TRANSACTION = 100;
export const WRITES_PER_TRANSACTION = 500;

/**
 * Request bodies. Cloud Functions parses the body before the app runs, so `express.json`'s own
 * limit never fires there; these are checked against `req.rawBody` instead.
 */
export const MCP_BODY_BYTES = 2 * 1024 * 1024;
export const OAUTH_BODY_BYTES = 16 * 1024;
/** Messages in one HTTP request, each of them possibly a tool call. The MCP SDK allows 100. */
export const MCP_BATCH_MAX = 10;
/** `/register` is unauthenticated and stored for 30 days, so its metadata is kept small. */
export const CLIENT_METADATA_BYTES = 4 * 1024;
export const CLIENT_NAME_CHARS = 100;
/**
 * A rotated refresh token used again after this long means it leaked, and the grant ends (OAuth
 * 2.1 section 4.3.1). Sooner is a client racing itself with two refreshes, which is refused only.
 */
export const REFRESH_REUSE_GRACE_MS = 60 * 1000;

/**
 * The SDK limits each OAuth endpoint per IP address and function instance. Claude's web and desktop
 * apps register, refresh and revoke from Anthropic's servers, so one address stands for everyone who
 * uses them: the SDK's defaults (20 registrations an hour, 50 token calls in 15 minutes) would refuse
 * the 21st person who connects in an hour. `/authorize` opens in each person's browser and keeps the
 * SDK's default.
 */
export const OAUTH_RATE_LIMITS = {
  register: { windowMs: 60 * 60 * 1000, max: 500 },
  token: { windowMs: 15 * 60 * 1000, max: 2_000 },
  revoke: { windowMs: 15 * 60 * 1000, max: 500 },
};

/** Name of the cookie that ties a consent to the browser that started `/authorize` (7.1). */
export const CONSENT_COOKIE = 'locapush_mcp_consent';

/**
 * Section 7.2. Remote callbacks must match exactly; loopback clients (Claude Code, Codex, Zed and
 * other local tools) may use any port and path on `localhost` or `127.0.0.1`. One unlisted callback
 * refuses the whole registration, so every callback a client sends is here, its loopback ones aside.
 */
export const REMOTE_REDIRECT_URIS: readonly string[] = [
  // Claude: https://claude.com/docs/connectors/building/authentication
  'https://claude.ai/api/mcp/auth_callback',
  'https://claude.com/api/mcp/auth_callback',
  // ChatGPT: https://developers.openai.com/plugins/build/auth
  'https://chatgpt.com/connector_platform_oauth_redirect',
  // VS Code: src/vs/base/common/oauth.ts in microsoft/vscode
  'https://vscode.dev/redirect',
  'https://insiders.vscode.dev/redirect',
  // Cursor: https://cursor.com/docs/mcp
  'cursor://anysphere.cursor-mcp/oauth/callback',
  'https://www.cursor.com/agents/mcp/oauth/callback',
  // Google Antigravity: https://antigravity.google/docs/build-mcp-servers/
  'https://antigravity.google/oauth-callback',
  'https://antigravity.google.com/oauth/callback',
];

/** ChatGPT gives each connector its own callback, with an id it does not publish the shape of. */
const CHATGPT_CONNECTOR_CALLBACK =
  /^https:\/\/chatgpt\.com\/connector\/oauth\/[A-Za-z0-9_-]{1,200}$/;

export function isAllowedRedirectUri(uri: string): boolean {
  if (REMOTE_REDIRECT_URIS.includes(uri) || CHATGPT_CONNECTOR_CALLBACK.test(uri)) return true;
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return false;
  }
  return (
    url.protocol === 'http:' &&
    (url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]') &&
    url.username === '' &&
    url.password === ''
  );
}

/**
 * Section 8.2: `%@`, `%d`, `%lld`, `%1$s`, `%.2f` and friends. Locapush strings use `{name}`; a
 * printf specifier would pass validation (it is not a placeholder to Locapush) and ship broken.
 * `%%` is a literal percent sign and is allowed.
 */
// No space flag: "50% off" is prose, not `% o`.
const PRINTF =
  /%(?!%)(?:\d+\$)?[-+0#]*(?:\d+|\*)?(?:\.(?:\d+|\*))?(?:hh|h|ll|l|q|L|z|t|j)?[@dDiuUxXoOfeEgGcCsSpaA]/;

export function hasPrintfSpecifier(text: string): boolean {
  return PRINTF.test(text.replaceAll('%%', ''));
}

/** Start of the current UTC day, for "publishes today". */
export function startOfUtcDay(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}
