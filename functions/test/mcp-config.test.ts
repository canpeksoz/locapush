import { describe, expect, it } from 'vitest';
import { hasPrintfSpecifier, isAllowedRedirectUri } from '../src/mcp/config';
import { transactionGroups } from '../src/mcp/tools';

describe('redirect URI allow-list (docs/mcp-design.md 7.2)', () => {
  it("admits Claude's callbacks and loopback clients on any port", () => {
    expect(isAllowedRedirectUri('https://claude.ai/api/mcp/auth_callback')).toBe(true);
    expect(isAllowedRedirectUri('https://claude.com/api/mcp/auth_callback')).toBe(true);
    expect(isAllowedRedirectUri('http://localhost:53123/callback')).toBe(true);
    expect(isAllowedRedirectUri('http://127.0.0.1:8080/')).toBe(true);
  });

  it('admits every callback the other AI apps register, because one refusal refuses them all', () => {
    for (const uri of [
      // ChatGPT: one per connector, and the shared one.
      'https://chatgpt.com/connector/oauth/XuuuHAzzHOni',
      'https://chatgpt.com/connector_platform_oauth_redirect',
      // VS Code registers these four together.
      'https://insiders.vscode.dev/redirect',
      'https://vscode.dev/redirect',
      'http://127.0.0.1/',
      'http://127.0.0.1:33418/',
      // Cursor registers these three together.
      'cursor://anysphere.cursor-mcp/oauth/callback',
      'https://www.cursor.com/agents/mcp/oauth/callback',
      'http://localhost:8787/callback',
      'https://antigravity.google/oauth-callback',
      'https://antigravity.google.com/oauth/callback',
    ]) {
      expect(isAllowedRedirectUri(uri), uri).toBe(true);
    }
  });

  it('admits a ChatGPT callback only in its exact shape', () => {
    for (const uri of [
      'https://chatgpt.com/connector/oauth/',
      'https://chatgpt.com/connector/oauth/a/b',
      'https://chatgpt.com/connector/oauth/..%2Fx',
      'https://chatgpt.com/connector/oauth/a?next=https://evil.example',
      'https://chatgpt.com/connector/oauth/a\n',
      'https://chatgpt.com.evil.example/connector/oauth/abc',
      'http://chatgpt.com/connector/oauth/abc',
      'cursor://evil.extension/oauth/callback',
    ]) {
      expect(isAllowedRedirectUri(uri), uri).toBe(false);
    }
  });

  it('refuses any other host, a lookalike, https loopback tricks and credentials in the URL', () => {
    expect(isAllowedRedirectUri('https://evil.example/callback')).toBe(false);
    expect(isAllowedRedirectUri('https://claude.ai.evil.example/api/mcp/auth_callback')).toBe(
      false,
    );
    expect(isAllowedRedirectUri('https://claude.ai/api/mcp/auth_callback/../x')).toBe(false);
    expect(isAllowedRedirectUri('http://localhost.evil.example/')).toBe(false);
    expect(isAllowedRedirectUri('http://user:pw@localhost:1/')).toBe(false);
    expect(isAllowedRedirectUri('not a url')).toBe(false);
  });
});

describe('printf specifiers (8.2)', () => {
  it.each(['%@ items', '%d left', '%lld days', '%1$s and %2$s', '%.2f km'])(
    'finds one in %s',
    (text) => {
      expect(hasPrintfSpecifier(text)).toBe(true);
    },
  );
  it.each([
    '100%% done',
    'Hello {name}',
    '{count, plural, one {# item} other {# items}}',
    '50% off',
  ])('finds none in %s', (text) => {
    expect(hasPrintfSpecifier(text)).toBe(false);
  });
});

describe('transaction groups', () => {
  const ids = (n: number) => Array.from({ length: n }, (_, i) => i);

  it('holds at most 100 keys', () => {
    expect(transactionGroups(ids(250), () => 2).map((g) => g.length)).toEqual([100, 100, 50]);
  });

  it('holds at most 500 writes, the project document included', () => {
    // 100 keys with five translations each would be 601 writes in one transaction.
    const groups = transactionGroups(ids(100), () => 6);
    expect(groups.every((g) => 1 + g.length * 6 <= 500)).toBe(true);
    expect(groups.flat()).toEqual(ids(100));
  });
});
