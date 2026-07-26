// find-form-url.mjs - when the landing page has no form, follow likely links to find one.
//
// Run this after form-recon.mjs on the ids that came back with forms=0. Most sites keep the
// contact form on a separate page; this walks the anchors whose href or label looks like a
// contact/enquiry/application link, fetches each candidate, and reports which ones actually
// contain a form (and what CAPTCHA is on it).
//
//   node find-form-url.mjs <recon-outdir> <id> [<id> ...]
//   node find-form-url.mjs ./recon-out acme globex --lang both
//
// Writes <id>__form.json next to the input for each candidate that has a real form.
//
// MIT licensed.

import fs from 'node:fs';
import path from 'node:path';
import { get, detectCaptcha, parseForms, textOf } from './form-recon.mjs';

const args = process.argv.slice(2);
const dir = args[0];
const langIdx = args.indexOf('--lang');
const lang = langIdx >= 0 ? args[langIdx + 1] : 'both';
const ids = args.slice(1).filter((a, i) => !a.startsWith('--') && !(args.slice(1)[i - 1] || '').startsWith('--'));

if (!dir || ids.length === 0) {
  console.error('usage: node find-form-url.mjs <recon-outdir> <id> [<id> ...] [--lang en|ja|both]');
  process.exit(2);
}

const PATTERNS = {
  en: 'contact|inquiry|enquiry|enquiries|get-in-touch|reach-us|form|apply|application|register|partner|support',
  ja: '問い?合わ?せ|お問合せ|お問い合わせ|フォーム|申込|申し込み|応募|エントリ|登録|パートナー|協力',
};
const WANT = new RegExp(
  lang === 'en' ? PATTERNS.en : lang === 'ja' ? PATTERNS.ja : `${PATTERNS.en}|${PATTERNS.ja}`,
  'i'
);
const LINKRE = /<a[^>]+href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;

for (const id of ids) {
  const f = path.join(dir, id + '.json');
  if (!fs.existsSync(f)) { console.log(id, 'no json - run form-recon.mjs first'); continue; }

  const j = JSON.parse(fs.readFileSync(f, 'utf8'));
  const base = j.finalUrl || j.url;

  let html;
  try { html = (await get(base)).html; }
  catch { console.log(id, 'refetch ERR'); continue; }

  const cands = [];
  LINKRE.lastIndex = 0;
  let m;
  while ((m = LINKRE.exec(html)) !== null) {
    const href = m[1];
    const label = m[2].replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
    if (!WANT.test(href + ' ' + label)) continue;
    if (/^(mailto:|tel:|javascript:|#)/i.test(href)) continue;
    let u;
    try { u = new URL(href, base).href; } catch { continue; }
    if (u === base) continue;
    cands.push([u, label]);
  }

  // De-duplicate by URL and cap the fan-out: eight candidates is plenty, and it keeps this
  // polite towards the sites being checked.
  const uniq = [...new Map(cands.map((c) => [c[0], c])).values()].slice(0, 8);
  console.log(`=== ${id} (${j.name || ''}) base=${base}  candidates=${uniq.length}`);

  for (const [u, label] of uniq) {
    try {
      const r = await get(u, 20000);
      // 3+ fields: a real contact form, not a newsletter box or a search field.
      const forms = parseForms(r.html, r.finalUrl).filter((x) => x.fields.length >= 3);
      const cap = detectCaptcha(r.html);
      console.log('   ', r.status, 'forms=' + forms.length, 'captcha=' + (cap.join('+') || 'none'),
        '|', label.slice(0, 30), '|', u);
      if (forms.length) {
        fs.writeFileSync(
          path.join(dir, id + '__form.json'),
          JSON.stringify({ id, name: j.name, formUrl: r.finalUrl, status: r.status, captcha: cap, forms,
            text: textOf(r.html).slice(0, 5000) }, null, 1),
          'utf8'
        );
      }
    } catch (e) {
      console.log('    ERR', u, String(e).slice(0, 60));
    }
  }
}
