import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { LOCALES, resolveLocale, type LocaleInfo } from '@locapush/shared';
import { LocaleSearch } from '@/components/LocaleSearch';

/**
 * The one control in the panel that can add a target locale, so what it refuses is what the
 * product cannot target at all. The cases below are the boundary of {@link resolveLocale} as seen
 * from the UI: what it admits, what it still refuses, and what it must not start listing.
 */
function setup(props: Partial<Parameters<typeof LocaleSearch>[0]> = {}) {
  const onPick = vi.fn<(locale: LocaleInfo) => void>();
  const { unmount } = render(
    <LocaleSearch label="Add a target locale" onPick={onPick} {...props} />,
  );
  return {
    user: userEvent.setup(),
    onPick,
    unmount,
    field: screen.getByLabelText('Add a target locale'),
  };
}

/** Every option currently offered, by the code column each row renders in monospace. */
function offeredCodes(): string[] {
  return screen
    .queryAllByRole('button')
    .map((button) => button.querySelector('.font-mono')?.textContent ?? '');
}

describe('locale search', () => {
  it('offers a regional variant the registry does not carry, and picks it by its canonical code', async () => {
    // The measured starting point: `es-MX` is not in the registry, so `searchLocales` can never
    // return it and nothing else in the panel could add it.
    expect(LOCALES.some((locale) => locale.code === 'es-MX')).toBe(false);

    const { user, onPick, field } = setup();
    await user.type(field, 'es-MX');

    const option = screen.getByRole('button', { name: /^Mexican Spanish/ });
    // Marked, so the row reads as "you are adding a regional variant" rather than as a registry
    // entry the list had been hiding.
    expect(option).toHaveTextContent('Regional variant');

    await user.click(option);
    expect(onPick).toHaveBeenCalledTimes(1);
    expect(onPick.mock.calls[0]?.[0]).toMatchObject({
      code: 'es-MX',
      englishName: 'Mexican Spanish',
      nativeName: 'español de México',
      rtl: false,
    });
  });

  it('normalises the typed case, because only the code is ever stored', async () => {
    const { user, onPick, field } = setup();
    await user.type(field, 'ES-mx');

    await user.click(screen.getByRole('button', { name: /^Mexican Spanish/ }));
    expect(onPick.mock.calls[0]?.[0].code).toBe('es-MX');
  });

  it('inherits direction from the base language rather than the region', async () => {
    const { user, field } = setup();
    await user.type(field, 'ar-EG');

    const option = screen.getByRole('button', { name: /Egypt/ });
    expect(option).toHaveTextContent('Regional variant');
    expect(option).toHaveTextContent('RTL');
  });

  it('does NOT enumerate the variants: a language query returns the registry and nothing more', async () => {
    const { user, field } = setup();
    await user.type(field, 'es');

    // The set of `es-*` codes is every real region crossed with Spanish; it cannot be listed, and
    // the point of the change is that it is reached by typing a code, not by browsing.
    const codes = offeredCodes();
    expect(codes.length).toBeGreaterThan(0);
    for (const code of codes) {
      expect(LOCALES.some((locale) => locale.code === code)).toBe(true);
    }
    expect(codes).not.toContain('es-MX');
    expect(screen.queryByText('Regional variant')).toBeNull();
  });

  it('keeps MAX_RESULTS honest: at most eight rows, and the rest are counted', async () => {
    const { user, field } = setup();
    await user.type(field, 'a');

    const codes = offeredCodes();
    expect(codes.length).toBe(8);
    // The overflow line is the only thing telling the reader the list is truncated.
    expect(screen.getByText(/more — keep typing to narrow it down/)).toBeInTheDocument();
  });

  it('refuses an unregistered base language and an unreal region — the negative control', async () => {
    // Without this the change would be "accept anything the user types", which is a different
    // and much worse feature: a typo would become a locale nobody ever translates.
    for (const query of ['xx-MX', 'klingon', 'es-XX', 'zh-Hans-CN', 'es_MX']) {
      const { user, field, unmount } = setup();
      await user.type(field, query);
      expect(resolveLocale(query)).toBeUndefined();
      expect(screen.getByText(/No locale matches/)).toBeInTheDocument();
      expect(screen.queryByText('Regional variant')).toBeNull();
      // One field per iteration: `cleanup` only runs after the whole `it`, and a second mounted
      // copy would make every query in the next round ambiguous.
      unmount();
    }
  });

  it('never offers a regional variant that is already chosen', async () => {
    const { user, field } = setup({ exclude: ['es-MX'] });
    await user.type(field, 'es-MX');

    // `exclude` holds canonical codes, so the check has to survive the typed case as well.
    expect(screen.queryByRole('button', { name: /^Mexican Spanish/ })).toBeNull();
    expect(screen.getByText(/No locale matches/)).toBeInTheDocument();
  });

  it('does not offer a registered code twice when resolveLocale returns the registry entry', async () => {
    const { user, field } = setup();
    await user.type(field, 'pt-BR');

    // `pt-BR` IS in the registry — the asymmetry that motivated `resolveLocale` — so it must come
    // back as one plain row, not as a registry row plus a synthesised duplicate.
    expect(offeredCodes()).toEqual(['pt-BR']);
    expect(screen.queryByText('Regional variant')).toBeNull();
  });
});
