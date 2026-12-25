# Run your own Locapush

This page goes from an empty Firebase project to an app that loads its text from your own server. Each
step says what you do in a web console and what you run in a terminal.

You need a Google account, a payment card on the Firebase project (Cloud Functions need the
pay-as-you-go **Blaze** plan), and on your computer: Node 24, Java 21 for the tests, and the
[Firebase CLI](https://firebase.google.com/docs/cli). A small project mostly stays inside Google's free
quotas, but nothing here caps what Google bills you: set a budget alert.

Want to look first? `pnpm dev` runs everything on your computer without a Google project. See the
[README](../README.md).

In the commands below, `my-locapush` is your Firebase project id. Replace it everywhere.

## 1. Create the Firebase project

In the [Firebase console](https://console.firebase.google.com):

1. **Create a project**, then upgrade it to **Blaze**. The id cannot start with `demo-`: the emulators
   use that prefix.
2. **Authentication › Sign-in method › Google**: enable it and save. It is the only sign-in method.
3. **Firestore Database**: create the `(default)` database. The hosted version uses `eur3`.
4. **Storage**: create the default bucket. It stays private.
5. **Project settings › Your apps › Web app**: add one, and keep the `apiKey`, `appId` and
   `messagingSenderId` it shows. They identify the project and are not secrets.

Published releases need a bucket of their own, which anyone may read. Open **Cloud Shell** (the terminal
icon at the top of the [Google Cloud console](https://console.cloud.google.com)) and run:

```bash
gcloud storage buckets create gs://my-locapush-bundles --project=my-locapush \
  --location=europe-west1 --uniform-bucket-level-access --no-public-access-prevention
gcloud storage buckets add-iam-policy-binding gs://my-locapush-bundles \
  --member=allUsers --role=roles/storage.legacyObjectReader
```

Use `legacyObjectReader`, not `objectViewer`. Both let your apps read a release; `objectViewer` also lets
anyone list the bucket and find every app in it.

## 2. Point the code at your project

```bash
git clone https://github.com/canpeksoz/locapush.git
cd locapush
corepack enable
pnpm install
pnpm setup:project my-locapush \
  --api-key AIza... --app-id 1:123:web:abc --sender-id 123 --allowed-domain example.com
```

`--allowed-domain` is your own email domain: people with an address there can be invited without any more
setup. It must not be a public mail provider, such as gmail.com, because everyone with an address at that
domain may then sign in to your panel. If you have no domain, use `example.com`, which belongs to nobody.
Add `--dry-run` to see every change without writing it.

Then open `packages/shared/src/deployment.ts` and fill in `PUBLIC_SITE`: your website, your privacy
policy, your terms and an email address for questions. The connector's sign-in page and the panel show
them to your users.

The functions run in `europe-west1`. The region is written in many files, so treat it as fixed: create the
bucket there too.

Commit the result to a branch of your own. The tests sign in with the domain the repository comes with,
so the security-rules tests fail after you change it; run them before this step if you want to.

## 3. Deploy

```bash
firebase login
firebase deploy --only firestore,storage
pnpm deploy:functions
pnpm build
firebase deploy --only hosting
```

Keep this order: the panel needs the functions, and the functions need the rules. The first functions
deploy can fail while Google is still creating its service accounts. Wait a few minutes and run it
again. `pnpm deploy:functions` ends with a check that a browser can reach every function, and says that
`mcp` has no address yet. Step 5 sets it.

If the functions deploy but cannot read the database or publish, look at the roles of their service account.
Projects in a newer Google Cloud organization give the default one no role; elsewhere it is an **Editor**. To
give it that role:

```bash
gcloud functions describe publishRelease --gen2 --region=europe-west1 --project=my-locapush \
  --format='value(serviceConfig.serviceAccountEmail)'
gcloud projects add-iam-policy-binding my-locapush --role=roles/editor \
  --member=serviceAccount:THE_ADDRESS_ABOVE
```

The panel is now at `https://my-locapush.web.app`.

## 4. Make yourself the owner

1. Open the panel and sign in with Google once. It tells you that you have no access yet. That is
   expected.
2. Give the script access to the project, in one of two ways:
   - With the [gcloud CLI](https://cloud.google.com/sdk/docs/install):
     `gcloud auth application-default login`, then
     `gcloud auth application-default set-quota-project my-locapush`.
   - With a key file: **Project settings › Service accounts › Generate new private key**, then set
     `GOOGLE_APPLICATION_CREDENTIALS` to its path. The file opens your whole project: keep it out of the
     repository and delete it when you are done.
3. Run the script. The first command only prints what the second one writes:

   ```bash
   pnpm bootstrap:workspace --project my-locapush --owner you@example.com
   pnpm bootstrap:workspace --project my-locapush --owner you@example.com --apply
   ```

   It creates the first workspace, makes you its owner, and allows your email domain to sign in. With a
   Gmail address, that means every Gmail account can sign in to the panel. They see nothing in it until
   they are a member of a workspace.

4. Reload the panel. You can now create a project, add strings and publish.

Anyone else needs an invitation from **Team**. For people with another email domain, add their company in
**Settings › Companies** first. A public mail provider is not a company, so an address such as
`someone@gmail.com` can be the owner but cannot be invited.

## 5. Turn on the MCP connector (optional)

The connector lets people work from Claude, Cursor and other assistants. It needs its own public address.

1. In the Google Cloud console, open **Cloud Run › mcp** and copy its URL. Use this one, not the
   `cloudfunctions.net` address: sign-in does not work on that one.
2. Put it into `functions/.env.my-locapush`, without a slash at the end:

   ```
   MCP_ISSUER_URL=https://mcp-....run.app
   ```

3. In Firebase, **Authentication › Settings › Authorized domains**: add the same host, or the sign-in
   page is refused.
4. Deploy the connector again: `pnpm deploy:functions functions:mcp`.
5. Add `https://mcp-....run.app/mcp` to your assistant. The [README](../README.md) shows how for each one.

**Anyone with a Google account can sign in to the connector.** Each person gets a private space with at
most 3 apps, 5,000 strings and 30 languages per app, and 10 publishes a day per app (20 releases with
rollbacks), and may send 2,000 calls and 100,000 strings a day. These numbers are in
`functions/src/mcp/config.ts`. The panel shows these spaces but changes nothing in them. To switch the
connector off, leave `MCP_ISSUER_URL` empty and deploy it again.

## 6. Machine translation in the panel (optional)

The panel can translate with Google, DeepL or Claude. Without any of them, everything else works and
people type the translations or import them. The connector does not use these engines: there, the
assistant translates.

- **Google Cloud Translation** has no key. Enable the API and give the functions' service account the role
  `roles/cloudtranslate.user`:

  ```bash
  gcloud services enable translate.googleapis.com --project=my-locapush
  gcloud functions describe mtWorker --gen2 --region=europe-west1 --project=my-locapush \
    --format='value(serviceConfig.serviceAccountEmail)'
  gcloud projects add-iam-policy-binding my-locapush --role=roles/cloudtranslate.user \
    --member=serviceAccount:THE_ADDRESS_ABOVE
  ```

- **DeepL and Claude** need a key: `firebase functions:secrets:set DEEPL_API_KEY` or
  `ANTHROPIC_API_KEY`. In the same change, add that name to `SECRETS_WITH_A_VERSION` in
  `packages/shared/src/mt-credentials.ts`, then deploy the functions.

- **Keys of your users.** A workspace owner can store their own DeepL or Claude key for a project once you
  set one more secret: 32 random bytes that encrypt those keys. Create them with `openssl rand -base64 32`,
  store them with `firebase functions:secrets:set BYO_KEY_ENCRYPTION_KEY`, add that name to the same list and
  deploy. Keep a copy: without it, the stored keys cannot be read again.

You pay these services yourself. [mt-providers.md](mt-providers.md) explains how an engine is chosen.

## 7. Connect an app

Give the SDK your project id from the panel and your own bucket:

- **Flutter:** `bundleBaseUrl: 'https://storage.googleapis.com/my-locapush-bundles'`
- **Swift:** `bundleBaseURL: URL(string: "https://storage.googleapis.com/my-locapush-bundles")!`. Always
  pass it: the default is the hosted version's bucket.

The panel's **Integrations** page prints the exact lines for Flutter, and `create_app` in the connector
returns them for both. The SDK guides are in
[locapush_flutter](../packages/locapush_flutter) and [locapush_swift](../packages/locapush_swift).

## Check that it works

```bash
pnpm check:auth-config     # is Google sign-in really on?
pnpm check:callables       # can a browser reach every function?
```

Both ask your live project and need no sign-in.

## Update to a newer version

```bash
git pull --rebase
pnpm install
```

Then repeat step 3. Your own settings are in your commit from step 2, so `git` tells you when a new
version changes the same lines.

Never delete the version folders in the bundles bucket: an app that is being updated may still be reading
an older one.
