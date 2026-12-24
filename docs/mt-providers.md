# Machine translation engines

The panel can fill in translations with Google Cloud Translation, DeepL or Claude. This page explains how an
engine is chosen and how to add another one. To switch an engine on, follow
[SELF-HOSTING.md](SELF-HOSTING.md), step 6.

The MCP connector does not use any of this. There, the assistant writes the translations.

## Which engine translates a string

Each project has an ordered list of engines (`mtProviderChain`): `google`, `deepl`, `claude`, unless it says
otherwise. A string goes to the first engine in the list that

1. is switched on in your deployment,
2. knows the target language, and
3. can write this kind of string.

The third point matters for plurals. Google and DeepL turn one text into one text. They cannot write the six
plural forms Arabic needs from the two English has, so plurals always go to Claude. Without Claude, a person
writes them.

| Engine   | What it needs                                | Plurals |
| -------- | -------------------------------------------- | ------- |
| `google` | the Cloud Translation API and a role, no key | no      |
| `deepl`  | the secret `DEEPL_API_KEY`                   | no      |
| `claude` | the secret `ANTHROPIC_API_KEY`               | yes     |

If no engine is switched on, the string waits in the queue and does not use up its attempts.

## What happens to a string

A person's action adds strings to the `mtQueue` collection. The function `mtWorker` runs every five minutes,
groups them by language and sends each group to its engine. Google and DeepL answer at once. Claude works
through the Message Batches API, which costs half as much and can take up to a day, so a later run collects
the answers.

Placeholders are hidden from Google and DeepL before a text is sent and put back afterwards
(`functions/src/mt/protect.ts`).

Every answer, from every engine, then passes `validateTranslation` in `functions/src/mt/request.ts`. A
translation that lost a placeholder, a plural form or the `#` that prints the number is not saved, and the
panel marks the string **Needs attention**.

## Add an engine

The contract is `TranslationProvider` in `packages/shared/src/mt-provider.ts`. An engine has to

- answer every request, matched by key and language and never by position,
- say for each failure whether another attempt could help,
- say which languages and which kinds of string it can handle, and
- leave the database alone. Only the worker writes.

Write it as a new file in `functions/src/mt/providers/`, then add its name to `MtProvider`. TypeScript shows you
the other places. Do not make an exception for it in the validation: an engine that cannot keep placeholders
cannot be used here.

The tests never call a real translation service. Use a fake, as in
`functions/test/mt-character-providers.test.ts`.
