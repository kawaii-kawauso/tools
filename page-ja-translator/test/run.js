// 使い方: node test/run.js
// 1) 模擬の翻訳エンジンで、content.js のDOM書き換えを確かめる
// 2) 本物の拡張として読み込み、ポップアップと content script のつながりを確かめる
const { chromium } = require("playwright");
const fs = require("fs");
const path = require("path");
const os = require("os");

const dir = path.resolve(__dirname, "..");
const fixture = fs.readFileSync(path.join(__dirname, "fixture.html"), "utf8");
const URL_ = "https://example.test/";
let failed = 0;
function check(name, ok, detail = "") {
  console.log(`${ok ? "ok  " : "NG  "} ${name}${ok ? "" : "  " + detail}`);
  if (!ok) failed++;
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// ページ側に chrome.* と Translator の偽物を置いてから content.js を読む。
// __delay で翻訳にかかる時間、__avail で内蔵APIの状態、__activation でクリック直後かどうかを変えられる
const STUB = `
  window.__calls = []; window.__gcalls = []; window.__delay = 0; window.__avail = "available"; window.__activation = null;
  window.__store = { sync: { sites: "example.test" }, local: {} };
  const listeners = { msg: [], changed: [] };
  const fire = async (ch, area) => { for (const f of listeners.changed) await f(ch, area); };
  window.chrome = {
    runtime: { onMessage: { addListener: (f) => listeners.msg.push(f) },
      sendMessage: async (m) => { __gcalls.push(m.text); await new Promise((r) => setTimeout(r, __delay)); return { ok: true, text: "G:" + m.text }; } },
    storage: {
      onChanged: { addListener: (f) => listeners.changed.push(f) },
      sync: {
        get: async (d) => ({ ...d, ...__store.sync }),
        set: async (o) => { const ch = {}; for (const k in o) ch[k] = { newValue: o[k] }; Object.assign(__store.sync, o); await fire(ch, "sync"); },
      },
      local: { get: async (k) => ({ [k]: __store.local[k] }), set: async (o) => Object.assign(__store.local, o) },
    },
  };
  window.__send = (msg) => new Promise((r) => { for (const f of listeners.msg) if (f(msg, {}, r) !== true) {} });
  window.Translator = {
    availability: async () => __avail,
    create: async (opts) => { window.__opts = opts; return { translate: async (t) => {
      __calls.push(t); if (__delay) await new Promise((r) => setTimeout(r, __delay)); return "訳:" + t; } }; },
  };
  Object.defineProperty(navigator, "userActivation", { get: () => ({ isActive: __activation ?? true }) });
  // 右下の表示は閉じたShadow DOMなので、テストでは開いたものにして中を見る
  const attach = Element.prototype.attachShadow;
  Element.prototype.attachShadow = function (o) { return attach.call(this, { ...o, mode: "open" }); };
`;

async function load(page, before = "") {
  await page.goto(URL_);
  if (before) await page.evaluate(before);
  await page.addScriptTag({ path: path.join(dir, "defaults.js") });
  await page.addScriptTag({ path: path.join(dir, "content.js") });
  await wait(100);
}
const uiText = (page) => page.evaluate(() => {
  const host = [...document.documentElement.children].find((e) => e.shadowRoot);
  return host?.shadowRoot.querySelector(".box")?.hidden === false ? host.shadowRoot.querySelector(".box").textContent : "";
});

async function domTests(browser) {
  const page = await browser.newPage();
  await page.route(URL_ + "**", (r) => r.fulfill({ contentType: "text/html", body: fixture }));
  await page.addInitScript(STUB);
  await page.goto(URL_);
  const original = await page.evaluate(() => document.body.innerHTML);
  await load(page);

  const t = (sel) => page.$eval(sel, (e) => e.textContent);
  check("ナビの文言を訳す", (await t("nav span")) === "訳:Pull requests", await t("nav span"));
  check("自分で決めた訳を使う", (await page.$eval("nav a", (e) => e.textContent)) === "アカウントのホーム");
  check("そのまま残す言葉は訳さない", (await page.$$eval("nav a", (a) => a[1].textContent)) === "Workers");
  check("前後の空白を保つ", (await t("#mixed")) === "  訳:Total requests  ", JSON.stringify(await t("#mixed")));
  check("placeholderを訳す", (await page.$eval("#search", (e) => e.placeholder)) === "訳:Search or jump to...");
  check("titleは訳し、aria-labelは訳さない", (await page.$eval("#btn", (e) => e.title + "|" + e.getAttribute("aria-label")))
    === "訳:Watch the talks|Add a domain");
  check("<head>（タブ名）は訳さない", (await page.title()) === "fixture");
  for (const sel of ["#num", "#ja", "#slug", "#email", ".commit-sha", ".blob-code", "#pre", "#code", "#ce", "#notr",
    "#tok", "#monaco", "#rtb", "#ce2"]) {
    const before = await page.evaluate((s) => { const d = document.createElement("div"); d.innerHTML = s[1]; return d.querySelector(s[0]).textContent; }, [sel, original]);
    check(`訳さない: ${sel}`, (await t(sel)) === before, await t(sel));
  }
  check("Markdownの本文は訳す", (await t("#md")) === "訳:This repository contains tools.");
  check("コードの前後の文は訳す", (await page.$eval("#code", (e) => e.parentElement.firstChild.nodeValue)) === "訳:Inline ");
  check("ページのlangから原文の言語を決める", (await page.evaluate(() => __opts.sourceLanguage)) === "en");

  await page.evaluate(() => { document.querySelector("#react").firstChild.nodeValue = "Loaded 3 items"; });
  await wait(50);
  check("書き換わった文言を訳し直す", (await t("#react")) === "訳:Loaded 3 items", await t("#react"));

  await page.evaluate(() => { const p = document.createElement("p"); p.id = "late"; p.textContent = "New issue"; document.body.append(p); });
  await wait(50);
  check("後から出た文言を訳す", (await t("#late")) === "訳:New issue");

  const calls = await page.evaluate(() => __calls.length);
  const flash = await page.evaluate(() => { const p = document.createElement("p"); p.textContent = "New issue"; document.body.append(p);
    return new Promise((r) => requestAnimationFrame(() => r(p.textContent))); });
  check("覚えている訳は描画前に書く（英語がちらつかない）", flash === "訳:New issue", flash);
  check("同じ文言はキャッシュから", (await page.evaluate(() => __calls.length)) === calls);

  // 1語ずつ増える表示：途中経過を全部は訳さない
  const c0 = await page.evaluate(() => __calls.length);
  await page.evaluate(async () => { const n = document.createTextNode(""); document.querySelector("#stream").append(n);
    const words = "the quick brown fox jumps over the lazy dog and keeps running far away from here now".split(" ");
    let s = ""; for (const w of words) { s += (s ? " " : "") + w; n.nodeValue = s; await new Promise((r) => setTimeout(r, 30)); } });
  await wait(700);
  const streamCalls = (await page.evaluate(() => __calls.length)) - c0;
  check("何度も変わる文字は落ち着いてから訳す", streamCalls <= 5 && (await t("#stream")).startsWith("訳:the quick"), `${streamCalls}回 ${await t("#stream")}`);

  // 訳済みのDOMの複製（Turboのスナップショット）と、一度外れて戻ったノード
  await page.evaluate(() => {
    document.body.append(document.querySelector("#md").cloneNode(true), document.querySelector("#btn").cloneNode(true));
    window.__md = document.querySelector("#mixed"); __md.remove();
  });
  await wait(50);
  await page.evaluate(() => document.body.append(__md));
  await page.evaluate(() => __send({ type: "toggle" }));
  const back = await page.evaluate(() => document.body.innerHTML);
  check("複製されたノードも原文に戻す", !back.includes("訳:"), back.match(/[^>]*訳:[^<]*/)?.[0]);

  // GitHub（Turbo）のように <body> ごと差し替える
  await page.evaluate(() => __send({ type: "toggle" }));
  await page.evaluate(() => { const b = document.createElement("body"); b.innerHTML = '<h2 id="turbo">Code and issues</h2>'; document.documentElement.replaceChild(b, document.body); });
  await wait(50);
  check("<body>差し替え後も訳す", (await t("#turbo")) === "訳:Code and issues");
  await page.evaluate(() => __send({ type: "toggle" }));
  check("原文に戻す", (await t("#turbo")) === "Code and issues");

  // 元のページで、戻したら1文字も違わないこと
  await load(page);
  await page.evaluate(() => __send({ type: "toggle" }));
  check("戻したHTMLが元と完全に一致", (await page.evaluate(() => document.body.innerHTML)) === original);

  // 翻訳待ちの間に止める・連打する
  await load(page, "__delay = 300");
  await page.evaluate(() => __send({ type: "toggle" }));
  await page.evaluate(async () => { for (let i = 0; i < 4; i++) await __send({ type: "toggle" }); });
  await wait(800);
  check("翻訳待ち中の停止・連打でも原文に戻る", (await page.evaluate(() => document.body.innerHTML)) === original);

  // 自動翻訳のサイトから外す → 戻る
  await load(page);
  await page.evaluate(() => chrome.storage.sync.set({ sites: "" }));
  check("自動翻訳を外すと原文に戻る", (await page.evaluate(() => document.body.innerHTML)) === original);

  // 手動で訳したタブは、別のサイトの登録で巻き戻らない
  await load(page, '__store.sync.sites = ""');
  await page.evaluate(() => __send({ type: "toggle" }));
  await wait(50);
  await page.evaluate(() => chrome.storage.sync.set({ sites: "github.com" }));
  await wait(50);
  check("関係ないサイトの登録で手動の翻訳が戻らない", (await t("nav span")) === "訳:Pull requests", await t("nav span"));
  await page.evaluate(() => chrome.storage.sync.set({ sites: "https://Example.test/path" }));
  check("サイトはURLで書いても一致する", (await page.evaluate(() => __send({ type: "status" }))).active === true);

  // 翻訳待ちの間にエンジンを切り替える：古いエンジンの訳が混ざらない
  await load(page, "__delay = 300");
  await wait(50);
  await page.evaluate(() => chrome.storage.sync.set({ engine: "google" }));
  await wait(1500);
  await page.evaluate(() => new Promise((r) => setTimeout(r, 2200)));
  const after = await page.evaluate(() => document.body.innerHTML);
  check("切り替え後は新しいエンジンの訳だけ", after.includes("G:Pull requests") && !after.includes("訳:"), after.match(/[^>]*訳:[^<]*/)?.[0]);
  const saved = await page.evaluate(() => JSON.stringify(__store.local));
  check("キャッシュにエンジンが混ざらない", !/"cache:google":\{[^}]*訳:/.test(saved), saved.slice(0, 200));

  // 内蔵翻訳のモデルが未ダウンロード：ボタンが出て、押すと訳す。待っている間に止めても、再開でまたボタンが出る
  await load(page, '__avail = "downloadable"; __activation = false');
  check("モデル準備のボタンを出す", (await uiText(page)).includes("翻訳モデルを準備する"), await uiText(page));
  await page.evaluate(async () => { await __send({ type: "toggle" }); await __send({ type: "toggle" }); });
  await wait(50);
  check("止めて再開してもボタンが出る", (await uiText(page)).includes("翻訳モデルを準備する"), await uiText(page));
  await page.evaluate(() => { const h = [...document.documentElement.children].find((e) => e.shadowRoot); h.shadowRoot.querySelector("button").click(); });
  await wait(50);
  check("ページのスクリプトからのクリックは受けない", (await t("nav span")) === "Pull requests");
  await page.locator("button", { hasText: "翻訳モデルを準備する" }).click();
  await wait(100);
  check("ボタンを押すと訳す", (await t("nav span")) === "訳:Pull requests", await t("nav span"));

  // 大きいページの処理時間（固有の文言1万件）
  await page.goto(URL_);
  await page.evaluate(() => { document.body.innerHTML = Array.from({ length: 10000 }, (_, i) => `<div><span>Row label ${i}</span></div>`).join(""); });
  await page.addScriptTag({ path: path.join(dir, "defaults.js") });
  const t0 = Date.now();
  await page.addScriptTag({ path: path.join(dir, "content.js") });
  await page.waitForFunction(() => document.body.lastChild.textContent.startsWith("訳:"), null, { timeout: 20000 });
  const ms = Date.now() - t0;
  check(`固有の文言1万件を3秒以内に訳す（${ms}ms、模擬エンジン）`, ms < 3000);
  await page.close();
}

// 閉じたShadow DOMの中も含めて、ページの文字を開発者用の接続（CDP）で読む
async function allText(page) {
  const cdp = await page.context().newCDPSession(page);
  const { root } = await cdp.send("DOM.getDocument", { depth: -1, pierce: true });
  const out = [];
  (function visit(n) { if (n.nodeType === 3) out.push(n.nodeValue); for (const c of [...(n.children || []), ...(n.shadowRoots || [])]) visit(c); })(root);
  return out.join(" ");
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
    await ctx.route(/^https?:\/\/(example|other)\.test\//, (r) => r.fulfill({ contentType: "text/html", body: fixture }));
    const page = await ctx.newPage();
    await page.goto(URL_);
    await wait(300);
    // page.evaluate などを使うとChromeが「ユーザーが操作した直後」とみなすので、ここではCDPで読む
    check("登録していないサイトでは何もしない", (await allText(page)).includes("Pull requests"));

    // ポップアップをタブで開き、「今のタブ」を上のページに向ける
    const target = await sw.evaluate(async () => {
      for (const t of await chrome.tabs.query({})) {
        try { if ((await chrome.tabs.sendMessage(t.id, { type: "status" }))?.host === "example.test") return t.id; } catch {}
      }
    });
    const errors = [];
    const popup = await ctx.newPage();
    popup.on("pageerror", (e) => errors.push(e.message));
    await popup.addInitScript((tid) => { chrome.tabs.query = async () => [{ id: tid }]; }, target);
    await popup.goto(`chrome-extension://${id}/popup.html`);
    await wait(300);
    check("ポップアップにサイト名が出る", (await popup.$eval("#host", (e) => e.textContent)) === "example.test");
    await popup.check("#siteAuto");
    await wait(500);
    check("「このサイトを自動で翻訳」を保存する", (await sw.evaluate(() => chrome.storage.sync.get("sites"))).sites === "example.test");
    // このChromiumの内蔵翻訳APIはモデルを取得できないので、準備ボタンが出れば content script から API が見えている
    const txt = await allText(page);
    check("内蔵翻訳APIが content script から見え、準備ボタンを出す", txt.includes("翻訳モデルを準備する（初回のみ"), txt.slice(-200));
    check("ポップアップがエラーなく動く", errors.length === 0, errors.join(" / "));

    // 入力中に閉じても保存する
    await popup.evaluate(() => { document.querySelector("details").open = true; });
    await popup.click("#keep");
    await popup.keyboard.type("\nMyKeepWord");
    await popup.close({ runBeforeUnload: true });
    await wait(300);
    check("入力中に閉じても保存する", ((await sw.evaluate(() => chrome.storage.sync.get("keep"))).keep || "").includes("MyKeepWord"));

    // 長すぎる設定は保存できないことを知らせる
    const p2 = await ctx.newPage();
    await p2.addInitScript((tid) => { chrome.tabs.query = async () => [{ id: tid }]; }, target);
    await p2.goto(`chrome-extension://${id}/popup.html`);
    await p2.evaluate(() => { document.querySelector("details").open = true; });
    await p2.fill("#dict", Array.from({ length: 400 }, (_, i) => `Some source phrase ${i}=訳語その${i}`).join("\n"));
    await p2.dispatchEvent("#dict", "change");
    await wait(300);
    check("長すぎる設定は保存できないと知らせる", (await p2.$eval("#saveError", (e) => !e.hidden && e.textContent.includes("保存できません"))));
    await p2.close();

    // http のページでは内蔵翻訳が使えないことを正しく案内する
    await sw.evaluate(() => chrome.storage.sync.set({ sites: "other.test" }));
    const p3 = await ctx.newPage();
    await p3.goto("http://other.test/");
    await wait(500);
    check("httpのページではhttpsが必要と案内する", (await allText(p3)).includes("https のページでしか"), (await allText(p3)).slice(-150));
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
