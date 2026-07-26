// form-recon.mjs - inspect web forms over plain HTTP. No browser, no headless Chrome.
//
// Answers, for a list of sites: is there a form? what fields does it want? what CAPTCHA is
// on it? Encoding-aware, so Japanese Shift_JIS / EUC-JP pages come out as readable text.
//
// Library:
//   import { get, detectCaptcha, parseForms, textOf } from './form-recon.mjs';
//
// CLI:
//   node form-recon.mjs targets.json [outdir] [--keywords a,b,c] [--concurrency 5]
//   targets.json = [{ "id": "acme", "name": "ACME Inc.", "url": "https://example.com/contact" }]
//
// MIT licensed.

import fs from 'node:fs';
import path from 'node:path';

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) ' +
  'Chrome/126.0.0.0 Safari/537.36';

/** Fetch a page and decode it with the charset the page actually declares. */
export async function get(url, timeout = 25000) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), timeout);
  try {
    const r = await fetch(url, {
      redirect: 'follow',
      signal: ac.signal,
      headers: {
        'User-Agent': UA,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'ja,en-US;q=0.9,en;q=0.8',
      },
    });
    const buf = Buffer.from(await r.arrayBuffer());

    // Charset detection: Content-Type header first, then <meta charset>. Skipping this step
    // is the single most common reason Japanese corporate sites come back as mojibake - a
    // meaningful share of them are still Shift_JIS or EUC-JP.
    let cs = (r.headers.get('content-type') || '').match(/charset=([\w-]+)/i)?.[1];
    if (!cs) {
      const head = buf.subarray(0, 4000).toString('latin1');
      cs = head.match(/charset=["']?([\w-]+)/i)?.[1];
    }
    cs = (cs || 'utf-8').toLowerCase();
    if (/shift[_-]?jis|sjis|windows-31j|ms932|cp932/.test(cs)) cs = 'shift_jis';
    else if (/euc-?jp/.test(cs)) cs = 'euc-jp';
    else cs = 'utf-8';

    let html;
    try { html = new TextDecoder(cs).decode(buf); }
    catch { html = buf.toString('utf8'); }

    return { status: r.status, finalUrl: r.url, html, ctype: r.headers.get('content-type') || '' };
  } finally {
    clearTimeout(t);
  }
}

/**
 * Identify which CAPTCHA (if any) guards a page.
 *
 * This is the decision that matters before you build anything: reCAPTCHA v3 scores you
 * silently and there is no widget to solve, v2 needs a human, Turnstile is often invisible,
 * and an arithmetic/image CAPTCHA is usually a plugin you can read the answer format from.
 * Detecting the type up front tells you whether a form is worth automating at all.
 */
export function detectCaptcha(html) {
  const h = html;
  const kinds = [];

  if (/challenges\.cloudflare\.com\/turnstile/i.test(h) || /cf-turnstile/i.test(h) || /_wpcf7_turnstile/i.test(h)) {
    kinds.push('Turnstile');
  }
  if (/hcaptcha\.com/i.test(h) || /h-captcha/i.test(h)) kinds.push('hCaptcha');

  // v3 is distinguishable by ?render=<sitekey> on api.js (as opposed to render=explicit).
  const v3 = /(google\.com|gstatic\.com|recaptcha\.net)\/recaptcha\/api\.js\?[^"'<>]*render=(?!explicit)/i.test(h);
  const hasApiJs = /recaptcha\/api\.js/i.test(h);
  const hasV2Div = /class=["'][^"']*g-recaptcha/i.test(h) || /grecaptcha\.render/i.test(h) || /data-sitekey/i.test(h);
  if (v3) kinds.push('reCAPTCHA v3');
  else if (hasApiJs || hasV2Div) kinds.push('reCAPTCHA v2');

  // Image / arithmetic CAPTCHAs, including the ones common on Japanese CMS plugins.
  if (/really[_-]?simple[_-]?captcha|captcha-image|認証文字|画像の文字|計算して|の答えを|siteguard/i.test(h)) {
    kinds.push('image/arithmetic CAPTCHA (probable)');
  }
  return kinds;
}

/**
 * Parse every <form> into { action, method, id, cls, fields, selects, radios }.
 * Regex rather than a DOM parser on purpose: zero dependencies, and it tolerates the broken
 * markup that real contact pages are full of, where a strict parser would bail out.
 * Hidden field values are truncated to 40 chars - enough to recognise a CSRF token or a
 * form-plugin marker, short enough not to hoard anything.
 */
export function parseForms(html, baseUrl) {
  const forms = [];
  const re = /<form\b([^>]*)>([\s\S]*?)<\/form>/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    const attrs = m[1], body = m[2];
    const action = (attrs.match(/\baction\s*=\s*["']([^"']*)["']/i) || [])[1] || '';
    const method = ((attrs.match(/\bmethod\s*=\s*["']([^"']*)["']/i) || [])[1] || 'get').toUpperCase();
    const id = (attrs.match(/\bid\s*=\s*["']([^"']*)["']/i) || [])[1] || '';
    const cls = (attrs.match(/\bclass\s*=\s*["']([^"']*)["']/i) || [])[1] || '';

    let post;
    try { post = new URL(action || baseUrl, baseUrl).href; } catch { post = action; }

    const fields = [];
    const fre = /<(input|textarea|select)\b([^>]*)>/gi;
    let f;
    while ((f = fre.exec(body)) !== null) {
      const tag = f[1].toLowerCase(), a = f[2];
      const name = (a.match(/\bname\s*=\s*["']([^"']*)["']/i) || [])[1] || '';
      const type = (a.match(/\btype\s*=\s*["']([^"']*)["']/i) || [])[1] || (tag === 'input' ? 'text' : tag);
      const required = /\brequired\b/i.test(a) || /aria-required\s*=\s*["']true/i.test(a);
      const val = (a.match(/\bvalue\s*=\s*["']([^"']*)["']/i) || [])[1] || '';
      if (!name) continue;
      fields.push({ tag, type, name, required, value: type === 'hidden' ? val.slice(0, 40) : '' });
    }

    // <select> options - you need the exact option values to fill "enquiry type" correctly.
    const selects = {};
    const sre = /<select\b([^>]*)>([\s\S]*?)<\/select>/gi;
    let s;
    while ((s = sre.exec(body)) !== null) {
      const nm = (s[1].match(/\bname\s*=\s*["']([^"']*)["']/i) || [])[1];
      if (!nm) continue;
      selects[nm] = [...s[2].matchAll(/<option\b[^>]*value\s*=\s*["']([^"']*)["'][^>]*>([\s\S]*?)<\/option>/gi)]
        .map((o) => o[1] + '|' + o[2].replace(/<[^>]*>/g, '').trim())
        .slice(0, 40);
    }

    // radio / checkbox groups, collected by name.
    const radios = {};
    for (const r of body.matchAll(/<input\b[^>]*type\s*=\s*["'](radio|checkbox)["'][^>]*>/gi)) {
      const a = r[0];
      const nm = (a.match(/\bname\s*=\s*["']([^"']*)["']/i) || [])[1];
      const v = (a.match(/\bvalue\s*=\s*["']([^"']*)["']/i) || [])[1] || '';
      if (!nm) continue;
      (radios[nm] = radios[nm] || []).push(v);
    }

    forms.push({ action: post, method, id, cls, fields, selects, radios });
  }
  return forms;
}

/** Strip tags/scripts/styles down to readable text. */
export function textOf(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// --------------------------------------------------------------------------- CLI

function isMain() {
  const a = process.argv[1] || '';
  return a.endsWith('form-recon.mjs');
}

if (isMain()) {
  const args = process.argv.slice(2);
  const opt = (name, def) => {
    const i = args.indexOf(name);
    return i >= 0 && args[i + 1] ? args[i + 1] : def;
  };
  const positional = args.filter((a, i) => !a.startsWith('--') && !(args[i - 1] || '').startsWith('--'));
  const file = positional[0];

  if (!file) {
    console.error('usage: node form-recon.mjs targets.json [outdir] [--keywords a,b,c] [--concurrency 5]');
    process.exit(2);
  }

  const outdir = positional[1] || path.join(path.dirname(path.resolve(file)), 'recon-out');
  const keywords = opt('--keywords', '').split(',').map((s) => s.trim()).filter(Boolean);
  const conc = parseInt(opt('--concurrency', '5'), 10);

  fs.mkdirSync(outdir, { recursive: true });
  const targets = JSON.parse(fs.readFileSync(file, 'utf8'));

  let i = 0;
  const run = async () => {
    while (i < targets.length) {
      const t = targets[i++];
      const res = { id: t.id, name: t.name, url: t.url };
      try {
        const r = await get(t.url);
        res.status = r.status;
        res.finalUrl = r.finalUrl;
        res.title = (r.html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1]?.replace(/\s+/g, ' ').trim() || '';
        res.captcha = detectCaptcha(r.html);
        // 2+ fields filters out the site-search box, which every page has.
        res.forms = parseForms(r.html, r.finalUrl).filter((f) => f.fields.length >= 2);
        const txt = textOf(r.html);
        res.textLen = txt.length;
        res.text = txt.slice(0, 6000);
        if (keywords.length) res.kw = keywords.filter((k) => txt.includes(k));
      } catch (e) {
        res.error = String(e).slice(0, 200);
      }
      fs.writeFileSync(path.join(outdir, t.id + '.json'), JSON.stringify(res, null, 1), 'utf8');
      const cap = res.captcha && res.captcha.length ? res.captcha.join('+') : res.error ? 'ERR' : 'none';
      console.log(
        [t.id, res.status ?? '-', 'forms=' + (res.forms ? res.forms.length : '-'), 'captcha=' + cap,
         (res.kw || []).join(','), res.error || ''].join('\t')
      );
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, conc) }, run));
  console.log(`\nwrote ${targets.length} report(s) to ${outdir}`);
}
