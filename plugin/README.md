# Locapush for Claude

Change the text in your Flutter or iOS app without a store release. This plugin adds two things to
Claude:

- the **Locapush connector**, which uploads your app's strings, saves the translations Claude writes, and
  publishes them as a release that installed apps load at their next launch;
- the **localize-app skill**, which knows the order of the steps, the string format and how to move an
  existing app over.

## Install

In Claude Code:

```
/plugin install locapush --marketplace canpeksoz/locapush
```

## Use it

Open your app's project and ask, for example:

- Localize this app with Locapush into Turkish and German.
- Upload the strings I changed today and translate what is missing.
- Fix the typo in the German onboarding title and publish it.
- Show the last releases and go back to the one before this.

The first time, Claude asks you to connect Locapush. You sign in with Google and approve the access.

## What it sends

The plugin sends the app names, string keys, texts, descriptions and translations you work on to your
Locapush account through `mcp.locapush.factiostudio.com`. A published release is a file that anyone with
its address can read, because your app reads it without a password. So do not put secrets in app strings.
Your source code is not sent: Claude reads it on your side and sends only strings.

Locapush is free and has limits: 3 apps per account, 5,000 strings and 30 languages per app, and 10
publishes per app per day.

- How it works: https://locapush.factiostudio.com/connector
- Privacy: https://factiostudio.com/privacy#locapush
- Terms: https://factiostudio.com/terms#locapush
- Help: support@factiostudio.com

You can also [run your own server](https://github.com/canpeksoz/locapush/blob/main/docs/SELF-HOSTING.md).
