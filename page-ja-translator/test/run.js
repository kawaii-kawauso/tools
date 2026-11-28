// 使い方: node test/run.js
// 1) 模擬の翻訳エンジンで、content.js のDOM書き換えを確かめる
// 2) 本物の拡張として読み込み、エラーなく動くかを確かめる
const { chromium } = require("playwright");
const fs = require("fs");
const path = require("path");
const os = require("os");

const dir = path.resolve(__dirname, "..");
const fixture = fs.readFileSync(path.join(__dirname, "fixture.html"), "utf8");
let failed = 0;
function check(name, ok, detail = "") {
  console.log(`${ok ? "ok  " : "NG  "} ${name}${ok ? "" : "  " + detail}`);
  if (!ok) failed++;
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// ページ側に chrome.* と Translator の偽物を置いてから content.js を読む
const STUB = `
  window.__calls = [];
  window.__store = { sync: { sites: "example.test" }, local: {} };
  const listeners = { msg: [], changed: [] };
  window.chrome = {
    runtime: { onMessage: { addListener: (f) => listeners.msg.push(f) }, sendMessage: async () => ({}) },
    storage: {
      onChanged: { addListener: (f) => listeners.changed.push(f) },
      sync: {
        get: async (d) => ({ ...d, ...__store.sync }),
        set: async (o) => { const ch = {}; for (const k in o) ch[k] = { newValue: o[k] };
          Object.assign(__store.sync, o); for (const f of listeners.changed) await f(ch, "sync"); },
      },
      local: { get: async (k) => ({ [k]: __store.local[k] }), set: async (o) => Object.assign(__store.local, o) },
    },
  };
  window.__send = (msg) => new Promise((r) => { for (const f of listeners.msg) f(msg, {}, r); });
  window.Translator = {
    availability: async () => "available",
    create: async (opts) => { window.__opts = opts; return { translate: async (t) => { __calls.push(t); return "訳:" + t; } }; },
  };
`;

async function domTests(browser) {
  const page = await browser.newPage();
  await page.route("http://example.test/**", (r) => r.fulfill({ contentType: "text/html", body: fixture }));
  await page.addInitScript(STUB);
  await page.goto("http://example.test/");
  const original = await page.evaluate(() => document.body.innerHTML);
  await page.addScriptTag({ path: path.join(dir, "defaults.js") });
  await page.addScriptTag({ path: path.join(dir, "content.js") });
  await wait(300);

  const t = (sel) => page.$eval(sel, (e) => e.textContent);
  check("ナビの文言を訳す", (await t("nav span")) === "訳:Pull requests", await t("nav span"));
  check("自分で決めた訳を使う", (await page.$eval("nav a", (e) => e.textContent)) === "アカウントのホーム");
  check("そのまま残す言葉は訳さない", (await page.$$eval("nav a", (a) => a[1].textContent)) === "Workers");
  check("前後の空白を保つ", (await t("#mixed")) === "  訳:Total requests  ", JSON.stringify(await t("#mixed")));
  check("placeholderを訳す", (await page.$eval("#search", (e) => e.placeholder)) === "訳:Search or jump to...");
  check("title/aria-labelを訳す", (await page.$eval("#btn", (e) => e.title + "|" + e.getAttribute("aria-label")))
    === "訳:Watch the talks|訳:Add a domain");
  for (const sel of ["#num", "#ja", "#slug", "#email", ".commit-sha", ".blob-code", "#pre", "#code", "#ce", "#notr"]) {
    const before = await page.evaluate((s) => { const d = document.createElement("div"); d.innerHTML = s[1]; return d.querySelector(s[0]).textContent; }, [sel, original]);
    check(`訳さない: ${sel}`, (await t(sel)) === before, await t(sel));
  }
  check("Markdownの本文は訳す", (await t("#md")) === "訳:This repository contains tools.");
  check("コードの前後の文は訳す", (await page.$eval("#code", (e) => e.parentElement.firstChild.nodeValue)) === "訳:Inline ");
  check("ページのlangから原文の言語を決める", (await page.evaluate(() => __opts.sourceLanguage)) === "en");

  // Reactのように同じテキストノードの値が書き換わる
  await page.evaluate(() => { document.querySelector("#react").firstChild.nodeValue = "Loaded 3 items"; });
  await wait(200);
  check("書き換わった文言を訳し直す", (await t("#react")) === "訳:Loaded 3 items", await t("#react"));

  // 後から足された要素
  await page.evaluate(() => { const p = document.createElement("p"); p.id = "late"; p.textContent = "New issue"; document.body.append(p); });
  await wait(200);
  check("後から出た文言を訳す", (await t("#late")) === "訳:New issue");

  // GitHub（Turbo）のように <body> ごと差し替える
  await page.evaluate(() => { const b = document.createElement("body"); b.innerHTML = '<h2 id="turbo">Code and issues</h2>'; document.documentElement.replaceChild(b, document.body); });
  await wait(200);
  check("<body>差し替え後も訳す", (await t("#turbo")) === "訳:Code and issues");

  // 同じ文言は一度しか翻訳しない
  const calls = await page.evaluate(() => __calls.length);
  await page.evaluate(() => { const p = document.createElement("p"); p.textContent = "New issue"; document.body.append(p); });
  await wait(200);
  check("同じ文言はキャッシュから", (await page.evaluate(() => __calls.length)) === calls);

  // 原文に戻す
  await page.evaluate(() => __send({ type: "toggle" }));
  check("原文に戻す", (await t("#turbo")) === "Code and issues");
  await page.evaluate(() => __send({ type: "toggle" }));
  await wait(200);
  check("もう一度訳す", (await t("#turbo")) === "訳:Code and issues");

  // 元のページで、戻したら1文字も違わないこと
  await page.goto("http://example.test/");
  await page.addScriptTag({ path: path.join(dir, "defaults.js") });
  await page.addScriptTag({ path: path.join(dir, "content.js") });
  await wait(300);
  await page.evaluate(() => __send({ type: "toggle" }));
  check("戻したHTMLが元と完全に一致", (await page.evaluate(() => document.body.innerHTML)) === original);

  // 自動翻訳のサイトから外す → 戻る
  await page.goto("http://example.test/");
  await page.addScriptTag({ path: path.join(dir, "defaults.js") });
  await page.addScriptTag({ path: path.join(dir, "content.js") });
  await wait(300);
  await page.evaluate(() => chrome.storage.sync.set({ sites: "" }));
  check("自動翻訳を外すと原文に戻る", (await page.evaluate(() => document.body.innerHTML)) === original);

  // 大きいページの処理時間（3000行の表）
  await page.goto("http://example.test/");
  await page.evaluate(() => { document.body.innerHTML = Array.from({ length: 3000 }, (_, i) => `<div><span>Row label ${i % 300}</span> <b>Status active</b></div>`).join(""); });
  await page.addScriptTag({ path: path.join(dir, "defaults.js") });
  const t0 = Date.now();
  await page.addScriptTag({ path: path.join(dir, "content.js") });
  await page.waitForFunction(() => document.body.lastChild.textContent.startsWith("訳:"), null, { timeout: 10000 });
  console.log(`     3000行（6000か所）を訳し終えるまで ${Date.now() - t0}ms（模擬エンジン）`);
  await page.close();
}

async function extensionTest() {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "pjt-"));
  const ctx = await chromium.launchPersistentContext(userDataDir, {
    headless: true,
    channel: "chromium", // ヘッドレス専用の軽量版は拡張を読めない
    args: [`--disable-extensions-except=${dir}`, `--load-extension=${dir}`],
  });
  try {
    let [sw] = ctx.serviceWorkers();
    if (!sw) sw = await ctx.waitForEvent("serviceworker", { timeout: 10000 });
    const id = sw.url().split("/")[2];
    check("拡張として読み込める", !!id);
    const errors = [];
    const popup = await ctx.newPage();
    popup.on("pageerror", (e) => errors.push(e.message));
    await popup.goto(`chrome-extension://${id}/popup.html`);
    await wait(300);
    check("設定画面がエラーなく開く", errors.length === 0, errors.join(" / "));
    check("設定画面に既定値が入る", (await popup.$eval("#engine", (e) => e.value)) === "builtin");
    // 自動翻訳サイトに登録して、本物のcontent scriptが動くか
    await popup.evaluate(() => chrome.storage.sync.set({ sites: "example.test" }));
    const page = await ctx.newPage();
    await page.route("http://example.test/**", (r) => r.fulfill({ contentType: "text/html", body: fixture }));
    await page.goto("http://example.test/");
    await page.waitForSelector("#page-ja-translator-ui", { state: "attached", timeout: 5000 }).catch(() => {});
    const msg = await page.evaluate(() => document.querySelector("#page-ja-translator-ui")?.shadowRoot?.querySelector(".box")?.textContent || "");
    // このテスト用Chromiumには内蔵翻訳APIがないので、その案内が出れば content script は動いている
    check("内蔵翻訳APIがないときに案内を出す", msg.includes("内蔵の翻訳API"), JSON.stringify(msg));
    check("訳せないときは原文のまま", (await page.$eval("nav span", (e) => e.textContent)) === "Pull requests");
  } finally {
    await ctx.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
}

(async () => {
  const browser = await chromium.launch();
  try { await domTests(browser); } finally { await browser.close(); }
  await extensionTest();
  console.log(failed ? `\n${failed}件失敗` : "\nすべて成功");
  process.exit(failed ? 1 : 0);
})();
