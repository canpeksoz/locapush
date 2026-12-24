/**
 * The protection measurement: 20 real source strings, three locales, two arms.
 *
 * MANUALLY RUN, NEVER A GATE. It calls the live Google Cloud Translation API and
 * spends real money, so it is not in `pnpm test` and nothing imports it.
 * It writes nothing to Firestore and reads no production data.
 */
import { PRODUCTION_PROJECT_ID } from '../packages/shared/src/deployment.ts';
const TOK = process.env.TOK;
const PROJ = PRODUCTION_PROJECT_ID;
const URL = `https://translation.googleapis.com/v3/projects/${PROJ}/locations/global:translateText`;

// The product's own strings, taken from the repo's fixtures.
const STRINGS = [
  'Good morning, {name}',
  'Hi {name}, you have {count} items',
  'Build habits that stick',
  'No habits yet. Create your first one.',
  'Something went wrong. Check your connection.',
  'Start free trial',
  'Track your progress',
  'Small daily actions compound into big results.',
  '{price} per year. Cancel anytime.',
  'Reminders',
  'Save',
  'Today',
  'Statistics',
  '{rate}% completion',
  'Best streak: {count} days',
  'Welcome back, {name}!',
  'Your {count} habits are waiting.',
  'Empty state when no habits exist',
  'Apps are on {version}, published {date}',
  'Deletes the project, all {count} keys and release history.',
];

const PLACEHOLDER = /\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}/g;
const names = (s) => (s.match(PLACEHOLDER) ?? []).map((m) => m.replace(/[{}\s]/g, ''));

function protect(src) {
  const units = [];
  const sent = src.replace(PLACEHOLDER, (m) => `__TMS_${units.push(m) - 1}__`);
  return { sent, units };
}
function restore(sent, units) {
  let out = sent;
  for (let i = 0; i < units.length; i += 1) {
    const tok = new RegExp(`__TMS_${i}__`, 'g');
    const hits = (out.match(tok) ?? []).length;
    if (hits !== 1) return null; // dropped or duplicated
    out = out.replace(tok, units[i]);
  }
  return /__TMS_|__tms_/i.test(out) ? null : out;
}

async function translate(contents, target) {
  const r = await fetch(URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${TOK}`,
      'x-goog-user-project': PROJ,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      contents,
      sourceLanguageCode: 'en',
      targetLanguageCode: target,
      mimeType: 'text/plain',
    }),
  });
  const d = await r.json();
  if (d.error) throw new Error(`${d.error.code} ${d.error.message.slice(0, 80)}`);
  return d.translations.map((t) => t.translatedText);
}

let charsSent = 0;
const rows = [];
for (const target of ['tr', 'ar', 'ru']) {
  for (const arm of ['off', 'on']) {
    const payload = STRINGS.map((s) => (arm === 'on' ? protect(s) : { sent: s, units: [] }));
    payload.forEach((p) => {
      charsSent += [...p.sent].length;
    });
    const out = await translate(
      payload.map((p) => p.sent),
      target,
    );
    let mismatch = 0,
      unrestorable = 0;
    out.forEach((text, i) => {
      const src = STRINGS[i];
      const final = arm === 'on' ? restore(text, payload[i].units) : text;
      if (final === null) {
        unrestorable += 1;
        mismatch += 1;
        return;
      }
      const want = names(src).slice().sort().join(',');
      const got = names(final).slice().sort().join(',');
      if (want !== got) mismatch += 1;
    });
    const withPh = STRINGS.filter((s) => names(s).length > 0).length;
    rows.push({ target, arm, mismatch, withPh, unrestorable });
  }
}

console.log('locale  arm   placeholder-mismatch   unrestorable');
for (const r of rows) {
  console.log(
    `${r.target.padEnd(7)} ${r.arm.padEnd(5)} ${String(r.mismatch).padStart(2)} / ${r.withPh} strings with placeholders   ${r.unrestorable}`,
  );
}
console.log(`\nCHARACTERS SENT TO GOOGLE: ${charsSent}`);
console.log(`ESTIMATED COST at $20/M: $${((charsSent / 1e6) * 20).toFixed(4)}`);
