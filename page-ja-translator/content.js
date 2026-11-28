// 画面の文言（テキストノードと一部の属性）だけを日本語に置き換える。
// DOMの構造には触らず nodeValue / 属性値だけを書き換え、原文を覚えておいて戻せるようにする。
(() => {
  if (window.__pageJaTranslator) return;
  window.__pageJaTranslator = true;

  const ATTRS = ["placeholder", "title", "aria-label"];
  const BASE_SKIP = [
    "script", "style", "noscript", "template", "code", "pre", "kbd", "samp", "var", "svg", "math",
    "[contenteditable='']", "[contenteditable='true']", "[translate='no']", ".notranslate",
    "#page-ja-translator-ui",
  ];
  // 入力欄は中身（入力された文字）を訳さないが、placeholder などの属性は訳す
  const FORM_FIELDS = "input,textarea,select";
  const CONCURRENCY = 4;
  const CACHE_MAX = 5000;

  let settings = { ...DEFAULT_SETTINGS };
  let keepSet = new Set();
  let dict = new Map();
  let skipSelector = BASE_SKIP.join(",");      // 属性も文字も訳さない場所
  let textSkipSelector = skipSelector;         // 文字は訳さない場所（入力欄を含む）

  let active = false;
  let observer = null;
  let flushTimer = 0;
  const queue = new Set();            // 次にまとめて処理する Text / Element
  const textState = new Map();        // Text -> { orig, tr }
  const attrState = new Map();        // Element -> Map(attr -> { orig, tr })
  const cache = new Map();            // 原文 -> 訳
  const inflight = new Map();         // 原文 -> Promise<訳>
  let running = 0;
  const waiters = [];
  let lastError = "";
  let cacheDirty = false;

  // ---------- 設定 ----------
  function applySettings(s) {
    settings = { ...DEFAULT_SETTINGS, ...s };
    keepSet = new Set(settingLines(settings.keep).map((w) => w.toLowerCase()));
    dict = parseDict(settings.dict);
    const extra = settingLines(settings.skipSelectors).filter(isValidSelector);
    skipSelector = [...BASE_SKIP, ...extra].join(",");
    textSkipSelector = skipSelector + "," + FORM_FIELDS;
  }

  function isValidSelector(sel) {
    try { document.createDocumentFragment().querySelector(sel); return true; } catch { return false; }
  }

  function siteEnabled() {
    const host = location.hostname.toLowerCase();
    return settingLines(settings.sites).some((s) => {
      s = s.toLowerCase();
      return host === s || host.endsWith("." + s);
    });
  }

  // ---------- 何を訳すか ----------
  function shouldTranslate(text) {
    const t = text.trim();
    if (t.length < 2 || t.length > 2000) return false;
    if (!/[A-Za-z]{2,}/.test(t)) return false;                     // 英字の語がない（数字・記号だけ）
    if (/[぀-ヿ一-鿿]/.test(t)) return false;     // すでに日本語を含む
    if (keepSet.has(t.toLowerCase())) return false;
    if (/^(https?:\/\/|www\.)\S+$/i.test(t)) return false;          // URL
    if (/^\S+@\S+\.\S+$/.test(t)) return false;                      // メールアドレス
    if (/^[\w-]+(\.[\w-]+)+$/.test(t) && !/\s/.test(t)) return false; // example.com / file.js
    if (/^[A-Za-z0-9]+([-_/.][A-Za-z0-9]+)+$/.test(t)) return false; // tokyo-night-explosion / src/app
    if (/^[0-9a-f]{7,40}$/i.test(t)) return false;                   // コミットID
    return true;
  }

  function skipped(el, selector = skipSelector) {
    return !el || !!el.closest(selector);
  }

  // ---------- 翻訳エンジン ----------
  let translatorPromise = null;

  function sourceLang() {
    // lang が無い・日本語なのに英語の文言がある（よくある）ときは英語とみなす
    const lang = (document.documentElement.lang || "").toLowerCase().split("-")[0];
    return lang && lang !== "ja" ? lang : "en";
  }

  async function getBuiltinTranslator() {
    if (!("Translator" in self)) {
      throw new Error("このChromeには内蔵の翻訳APIがありません（Chrome 138以降のPC版が必要）。設定で「Google翻訳」を選ぶと使えます");
    }
    const opts = { sourceLanguage: sourceLang(), targetLanguage: "ja" };
    const avail = await Translator.availability(opts);
    if (avail === "unavailable") throw new Error(`内蔵の翻訳APIは ${opts.sourceLanguage}→ja に対応していません`);
    if (avail !== "available" && !navigator.userActivation?.isActive) {
      // 初回は言語モデルのダウンロードが要り、Chromeはクリックなどの操作を条件にしている
      await askForClick("翻訳モデルを準備する（初回のみ・クリックしてください）");
    }
    return Translator.create({
      ...opts,
      monitor(m) {
        m.addEventListener("downloadprogress", (e) => showUi(`翻訳モデルをダウンロード中… ${Math.round(e.loaded * 100)}%`));
      },
    });
  }

  async function translateRaw(text) {
    if (settings.engine === "google") {
      const res = await chrome.runtime.sendMessage({ type: "google-translate", text });
      if (!res?.ok) throw new Error(res?.error || "Google翻訳に失敗しました");
      return res.text;
    }
    if (!translatorPromise) translatorPromise = getBuiltinTranslator().catch((e) => { translatorPromise = null; throw e; });
    const tr = await translatorPromise;
    return tr.translate(text);
  }

  async function withSlot(fn) {
    if (running >= CONCURRENCY) await new Promise((r) => waiters.push(r));
    running++;
    try { return await fn(); } finally {
      running--;
      waiters.shift()?.();
    }
  }

  function translate(text) {
    if (dict.has(text)) return Promise.resolve(dict.get(text));
    if (cache.has(text)) return Promise.resolve(cache.get(text));
    if (inflight.has(text)) return inflight.get(text);
    const p = withSlot(() => translateRaw(text))
      .then((tr) => {
        tr = String(tr ?? "").trim() || text;
        remember(text, tr);
        return tr;
      })
      .finally(() => inflight.delete(text));
    inflight.set(text, p);
    return p;
  }

  // ---------- キャッシュ（エンジンごとに chrome.storage.local へ） ----------
  const cacheKey = () => "cache:" + settings.engine;

  async function loadCache() {
    cache.clear();
    try {
      const key = cacheKey();
      const got = await chrome.storage.local.get(key);
      for (const [k, v] of Object.entries(got[key] || {})) cache.set(k, v);
    } catch { /* 拡張の再読み込み後などは読めない。メモリだけで動く */ }
  }

  function remember(text, tr) {
    cache.delete(text);
    cache.set(text, tr);
    while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
    if (!cacheDirty) {
      cacheDirty = true;
      setTimeout(saveCache, 2000);
    }
  }

  function saveCache() {
    cacheDirty = false;
    try { chrome.storage.local.set({ [cacheKey()]: Object.fromEntries(cache) }); } catch { /* 無視 */ }
  }

  // ---------- DOM ----------
  function splitSpace(s) {
    const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(s);
    return [m[1], m[2], m[3]];
  }

  function enqueue(node) {
    queue.add(node);
    if (!flushTimer) flushTimer = setTimeout(flush, 30);
  }

  function collect(root) {
    if (root.nodeType === Node.TEXT_NODE) { enqueue(root); return; }
    if (root.nodeType !== Node.ELEMENT_NODE && root.nodeType !== Node.DOCUMENT_NODE) return;
    const start = root.nodeType === Node.DOCUMENT_NODE ? root.documentElement : root;
    if (!start || skipped(start)) return;
    const walker = document.createTreeWalker(start, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode(n) {
        if (n.nodeType === Node.ELEMENT_NODE && n.matches(textSkipSelector)) {
          // 祖先は通過済みなので、属性を訳してよいかは自分自身だけ見ればよい
          if (!n.matches(skipSelector)) enqueue(n);
          return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    for (let n = walker.currentNode; n; n = walker.nextNode()) enqueue(n);
  }

  function flush() {
    flushTimer = 0;
    const nodes = [...queue];
    queue.clear();
    for (const n of nodes) {
      if (!active || !n.isConnected) continue;
      if (n.nodeType === Node.TEXT_NODE) handleText(n);
      else if (n.nodeType === Node.ELEMENT_NODE && settings.translateAttributes) handleAttrs(n);
    }
  }

  function handleText(node) {
    const value = node.nodeValue;
    const st = textState.get(node);
    if (st && value === st.tr) return;          // 自分が書いた訳
    if (skipped(node.parentElement, textSkipSelector)) return;
    const [lead, core, trail] = splitSpace(value);
    if (!shouldTranslate(core)) { textState.delete(node); return; }
    translate(core).then((tr) => {
      if (!active || node.nodeValue !== value || tr === core) return; // 待っている間に変わった
      const out = lead + tr + trail;
      textState.set(node, { orig: value, tr: out });
      node.nodeValue = out;
    }, reportError);
  }

  function handleAttrs(el) {
    for (const attr of ATTRS) {
      const value = el.getAttribute(attr);
      if (value == null) continue;
      const states = attrState.get(el);
      const st = states?.get(attr);
      if (st && value === st.tr) continue;
      if (!shouldTranslate(value) || skipped(el)) continue;
      translate(value.trim()).then((tr) => {
        if (!active || el.getAttribute(attr) !== value || tr === value.trim()) return;
        let m = attrState.get(el);
        if (!m) attrState.set(el, (m = new Map()));
        m.set(attr, { orig: value, tr });
        el.setAttribute(attr, tr);
      }, reportError);
    }
  }

  function onMutations(list) {
    for (const m of list) {
      if (m.type === "characterData") enqueue(m.target);
      else if (m.type === "attributes") enqueue(m.target);
      else for (const n of m.addedNodes) collect(n);
    }
  }

  function prune() {
    for (const n of textState.keys()) if (!n.isConnected) textState.delete(n);
    for (const el of attrState.keys()) if (!el.isConnected) attrState.delete(el);
  }

  // ---------- 開始・停止 ----------
  function start() {
    if (active) return;
    active = true;
    lastError = "";
    // GitHub（Turbo）などは <body> ごと差し替えるので <html> から見張る
    observer = new MutationObserver(onMutations);
    observer.observe(document.documentElement, {
      subtree: true, childList: true, characterData: true,
      attributes: true, attributeFilter: ATTRS,
    });
    collect(document);
    pruneTimer = setInterval(prune, 30000);
  }
  let pruneTimer = 0;

  function stop() {
    if (!active) return;
    active = false;
    observer?.disconnect();
    observer = null;
    clearInterval(pruneTimer);
    queue.clear();
    for (const [n, st] of textState) if (n.nodeValue === st.tr) n.nodeValue = st.orig;
    for (const [el, m] of attrState) {
      for (const [attr, st] of m) if (el.getAttribute(attr) === st.tr) el.setAttribute(attr, st.orig);
    }
    textState.clear();
    attrState.clear();
    hideUi();
  }

  function reportError(e) {
    const msg = e?.message || String(e);
    if (msg === lastError) return;
    lastError = msg;
    console.warn("[Page JA Translator]", msg);
    showUi(msg, true);
  }

  // ---------- 画面右下の小さな表示（Shadow DOM でページのCSSから切り離す） ----------
  let uiHost = null;
  let uiTimer = 0;

  function ui() {
    if (uiHost?.isConnected) return uiHost.shadowRoot;
    uiHost = document.createElement("div");
    uiHost.id = "page-ja-translator-ui";
    const root = uiHost.attachShadow({ mode: "open" });
    root.innerHTML = `<style>
      .box{position:fixed;right:16px;bottom:16px;z-index:2147483647;max-width:320px;padding:8px 12px;
        font:13px/1.5 system-ui,sans-serif;color:#fff;background:#333;border-radius:8px;box-shadow:0 2px 8px #0004}
      .box.err{background:#b00020} button{font:inherit;cursor:pointer;margin-top:4px}
    </style><div class="box" hidden></div>`;
    document.documentElement.appendChild(uiHost);
    return root;
  }

  function showUi(text, isError = false, autoHide = true) {
    const box = ui().querySelector(".box");
    box.textContent = text;
    box.className = "box" + (isError ? " err" : "");
    box.hidden = false;
    clearTimeout(uiTimer);
    if (autoHide) uiTimer = setTimeout(hideUi, isError ? 8000 : 3000);
  }

  function hideUi() {
    const box = uiHost?.shadowRoot?.querySelector(".box");
    if (box) box.hidden = true;
  }

  function askForClick(label) {
    return new Promise((resolve) => {
      showUi("", false, false);
      const box = ui().querySelector(".box");
      const btn = document.createElement("button");
      btn.textContent = label;
      btn.addEventListener("click", () => { hideUi(); resolve(); }, { once: true });
      box.appendChild(btn);
    });
  }

  // ---------- 拡張とのやりとり ----------
  chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
    if (msg?.type === "toggle") {
      active ? stop() : start();
      reply({ active });
    } else if (msg?.type === "status") {
      reply({ active, translated: textState.size, error: lastError });
    }
  });

  chrome.storage.onChanged.addListener(async (changes, area) => {
    if (area !== "sync") return;
    const got = await chrome.storage.sync.get(DEFAULT_SETTINGS);
    const engineChanged = got.engine !== settings.engine;
    applySettings(got);
    if (engineChanged) {
      translatorPromise = null;
      await loadCache();
    }
    if ("sites" in changes) {
      if (siteEnabled()) start();
      else stop();
    } else if (active) {
      // 訳し方の設定が変わったら、いったん原文に戻して訳し直す
      stop();
      start();
    }
  });

  (async () => {
    applySettings(await chrome.storage.sync.get(DEFAULT_SETTINGS));
    await loadCache();
    if (siteEnabled()) start();
  })();
})();
