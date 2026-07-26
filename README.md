# contact-form-recon

**Find out what a web form actually requires — fields, select options, CAPTCHA type — over plain HTTP. No browser, no headless Chrome, no dependencies.**

**Webフォームの「実際に必要な項目・選択肢・CAPTCHAの種類」を、素のHTTP取得だけで調べる。ブラウザ不要・依存パッケージゼロ。**

[English](#english) ・ [日本語](#日本語)

---

## English

### The problem

Before you automate anything involving a web form — or quote a client for it — you need to answer three questions for each site:

1. Is there a form on this page at all, or is it on some other page?
2. What does it want? Field names, required flags, the exact `<option>` values for "enquiry type", hidden CSRF/plugin markers.
3. **What CAPTCHA is on it?** This is the one that decides the estimate. reCAPTCHA **v3** scores you silently with no widget to solve. **v2** needs a human in the loop. **Turnstile** is often invisible but still a hard gate. An arithmetic or image CAPTCHA is usually a CMS plugin with a predictable shape.

The default reflex is to spin up headless Chrome for this. For recon that is slow, heavy, and unnecessary — the answers are all in the served HTML. This does it with `fetch` and regex, at ~5 sites concurrently, in a couple of hundred lines with zero `node_modules`.

### Install

```bash
git clone https://github.com/setlog-app/contact-form-recon.git
cd contact-form-recon
```

Node 18+ (uses built-in `fetch`). Nothing to install.

### Use

```bash
node form-recon.mjs targets.example.json ./recon-out
```

```
w3schools     200   forms=3   captcha=reCAPTCHA v2
wikipedia     200   forms=1   captcha=none
example-com   200   forms=0   captcha=none
```

Each site also gets a JSON report:

```json
{ "status": 200,
  "captcha": ["reCAPTCHA v2"],
  "forms": [{ "action": "https://www.w3schools.com/action_page.php",
              "method": "GET",
              "fields": ["fname:text", "lname:text"] }] }
```

For the ones that came back `forms=0`, follow the likely links:

```bash
node find-form-url.mjs ./recon-out example-com
```

It walks anchors whose href or label looks like contact / enquiry / apply / 問い合わせ, fetches up to 8 candidates, and writes `<id>__form.json` for any that hold a real form.

Input format:

```json
[{ "id": "acme", "name": "ACME Inc.", "url": "https://example.com/contact" }]
```

Optional keyword tally — count which of your terms appear in the page text, useful for qualifying a list:

```bash
node form-recon.mjs targets.json ./out --keywords "partner,reseller,franchise"
```

### As a library

```js
import { get, detectCaptcha, parseForms, textOf } from './form-recon.mjs';

const { html, finalUrl } = await get('https://example.com/contact');
console.log(detectCaptcha(html));        // e.g. [ 'reCAPTCHA v3' ]
console.log(parseForms(html, finalUrl)); // [{ action, method, fields, selects, radios }]
```

### Design notes

- **Charset detection is not optional.** `Content-Type` header first, then `<meta charset>`, with Shift_JIS / EUC-JP / windows-31j normalised. Skip this and a meaningful share of Japanese corporate sites come back as mojibake, which silently breaks both the keyword pass and the CAPTCHA text heuristics.
- **Regex, not a DOM parser.** Real contact pages are full of unclosed tags and stray markup that a strict parser rejects outright. Regex degrades gracefully, and keeps the dependency count at zero.
- **Field-count thresholds** — 2+ for the first pass, 3+ when following links — filter out the site-search box and the newsletter input that otherwise appear as "forms" on every page.
- **Hidden values truncated to 40 chars.** Enough to recognise a CSRF token or a form-plugin marker; short enough that the output is not hoarding anything.

### Scope and etiquette

This is a **read-only recon tool**. It fetches pages and parses them. It does not submit forms, solve CAPTCHAs, or log in.

Fetching a page is what a browser does, but that does not make every use of it acceptable. Before you point this at a list of sites: read each site's terms for automated-access clauses, honour `robots.txt` where it applies to your use, keep concurrency low (the default of 5 is already generous for small sites), and never use the output to send unsolicited messages where local law forbids it — Japan's 特定電子メール法, the UK's PECR, the US CAN-SPAM Act and the GDPR all have something to say about that, and they say different things.

---

## 日本語

### 何を解決するか

Webフォームがらみの自動化を作る前（あるいは見積もる前）に、各サイトについて次の3点を確定する必要があります。

1. そのページにフォームがあるのか、別ページなのか
2. 何を要求されるのか — フィールド名、必須フラグ、「お問い合わせ種別」の `<option>` の実値、hidden の CSRF/プラグイン用マーカー
3. 🔴 **CAPTCHAは何か** — 見積もりを左右するのはここです。reCAPTCHA **v3** は解くウィジェットが無く裏でスコアリングします。**v2** は人間が必要。**Turnstile** は不可視のことが多いが確実なゲート。算術/画像CAPTCHAはCMSプラグインで形が読めることが多い。

これを headless Chrome で調べるのが定番ですが、**答えは配信されたHTMLに全部書いてあります**。偵察に重いブラウザは要りません。本ツールは `fetch` と正規表現だけ、依存ゼロ、同時5件で処理します。

### 使い方

```bash
node form-recon.mjs targets.example.json ./recon-out
```

`forms=0` だったサイトは、リンクをたどってフォームURLを探します。

```bash
node find-form-url.mjs ./recon-out example-com
```

`問い合わせ / お問合せ / フォーム / 申込 / 応募 / contact / inquiry` 等にマッチするアンカーを最大8件まで取得し、実際にフォームがあったものを `<id>__form.json` に保存します。

入力形式:

```json
[{ "id": "acme", "name": "株式会社ACME", "url": "https://example.com/contact" }]
```

### 設計上のポイント

- **文字コード判定は必須**。`Content-Type` → `<meta charset>` の順に見て、Shift_JIS / EUC-JP / windows-31j を正規化します。**国内企業サイトはいまだにShift_JISが相当数あり**、ここを省くと文字化けしてキーワード判定もCAPTCHAのテキスト判定も静かに壊れます。
- **DOMパーサではなく正規表現**。実在のフォームページは閉じタグ抜けなどが多く、厳密なパーサはそこで落ちます。正規表現は劣化しつつも動き続け、依存もゼロに保てます。
- **フィールド数のしきい値**（1周目は2個以上、リンク追跡時は3個以上）でサイト内検索窓とメルマガ登録欄を除外します。これを入れないと全ページが「フォームあり」になります。
- **hidden の値は40文字で切り捨て**。CSRFトークンやプラグイン識別子が判別できれば十分で、余計なものを溜め込まないためです。

### 範囲と注意

**読み取り専用の偵察ツール**です。送信もCAPTCHA突破もログインもしません。

ページを取得する行為自体はブラウザと同じですが、それが常に許されるわけではありません。リストに向ける前に、**各サイトの利用規約の自動アクセス禁止条項を1件ずつ読み**、`robots.txt` を尊重し、同時実行数を低く保ってください（既定の5でも小規模サイトには十分な負荷です）。取得結果を**無差別な営業送信に使わないこと**。日本の特定電子メール法、英国のPECR、米国のCAN-SPAM、GDPR はいずれもこの点に規定があり、しかも要求内容が異なります。

---

MIT License. Built by **AI Jidoka Lab (Taku)** — <https://setlog-app.github.io/ai-jidoka-lab/>
