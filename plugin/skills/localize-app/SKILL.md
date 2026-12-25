---
name: localize-app
description: Translate a Flutter or iOS app and publish its text over the air with Locapush. Use when the user wants to localize or translate an app, add a language, change or fix app copy without a store release, see what is untranslated, or undo a text release.
---

# Localize an app with Locapush

Locapush keeps an app's strings, and the app downloads the published release at its next launch. The
connector's tools store and publish. You write the translations.

## Which steps apply

- **The app does not use Locapush yet:** all steps below.
- **New or changed strings, or a new language:** steps 2 to 5.
- **One text is wrong:** `sync_strings` for the source text or `push_translations` for one language, then
  step 5.
- **A release is wrong:** `list_releases`, then `rollback_app` with the version to go back to.

Call `list_apps` first in every case. It returns the app ids and shows whether changes are waiting to be
published.

## Steps

1. **Create the app.** If `list_apps` does not show it, call `create_app` with its platform and the
   language the code is written in. The reply has setup steps with the exact package, id and address: do
   those in the project.
2. **Upload the strings** with `sync_strings`, at most 500 per call, translations included. Read them from
   the app's own files: ARB files for Flutter, `.strings`, `.stringsdict` or `.xcstrings` for iOS. Send
   existing translations in the same call, so they are not translated again. Add a short `description` when
   a text is ambiguous ("button on the paywall").
3. **Add the languages** with `add_languages`.
4. **Translate.** For each language, call `get_untranslated`, write the translations, and save them with
   `push_translations`. Some are refused with a reason, such as a missing placeholder: fix and send those
   again. Repeat until `get_untranslated` returns nothing.
5. **Publish** once, with `publish_app`, after the last language. Installed apps change at their next
   launch, so ask first if the user did not ask you to publish.
6. **Report** what was published, in which languages, and what was refused.

## String format

- Key names use lowercase letters and digits, with single dots or underscores between them:
  `home.title`, `settings_logout_button`. Rename the ones that do not fit, such as `homeTitle`, and change
  the code that uses them.
- Placeholders are `{name}`. Replace `%@`, `%d` and `%1$s` with named placeholders, and change the code
  that fills them.
- A plural is one ICU string and the whole value:
  `{count, plural, one {You have # item} other {You have # items}}`. Give every plural category the
  target language has, and keep the `#`.
- Next to a brace, write an apostrophe twice: `l''{name}`.

## Good translations

- Translate the meaning in the app's tone. Keep product names as they are.
- Keep buttons and tab labels short: a longer word can break the layout.
- Use one word for one thing in the whole app. Read the app's own translation files before you add new
  translations.
