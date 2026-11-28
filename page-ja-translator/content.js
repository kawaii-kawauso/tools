// 画面の文言（テキストノードと一部の属性）だけを日本語に置き換える。
// DOMの構造には触らず nodeValue / 属性値だけを書き換え、原文を覚えておいて戻せるようにする。
(() => {
  if (window.__pageJaTranslator) return;
  window.__pageJaTranslator = true;

  // aria-label は画面に出ず、ページ側のスクリプトが値で要素を探すことも多いので訳さない
  const ATTRS = ["placeholder", "title"];
  const BASE_SKIP = [
    "head", "script", "style", "noscript", "template", "code", "pre", "kbd", "samp", "var", "svg", "math",
    "[contenteditable]:not([contenteditable='false'])", "[role='textbox']", "[translate='no']", ".notranslate",
    // ブラウザ上のコードエディタ・端末
    ".monaco-editor", ".cm-editor", ".CodeMirror", ".xterm", ".ace_editor",
  ];
  // 入力欄は中身（入力された文字や選択肢）を訳さないが、placeholder などの属性は訳す
  const FORM_FIELDS = "input,textarea,select";
  const CONCURRENCY = 4;
  const CACHE_MAX = 5000;
  const REVERSE_MAX = 20000;
  const CHURN_LIMIT = 20;       // 1つのノードを訳し直す上限
  const SETTLE_MS = 400;        // 何度も変わるノードは、値が落ち着いてから訳す
  const ERROR_PAUSE_MS = 30000; // 失敗が続いたら少し休む

  let settings = { ...DEFAULT_SETTINGS };
  let keepSet = new Set();
  let dict = new Map();
  let skipSelector = "";       // 属性も文字も訳さない場所
  let textSkipSelector = "";   // 文字は訳さない場所（入力欄を含む）

  let active = false;
  let gen = 0;                 // 停止・設定変更のたびに進める。古い問い合わせの結果を捨てるため
  let observer = null;
  let flushScheduled = false;
  const queue = new Set();
  const textState = new WeakMap();   // Text -> { orig, tr, changes }
  const attrState = new WeakMap();   // Element -> Map(attr -> { orig, tr })
  const reverseText = new Map();     // 書いた値 -> 原文（複製されたノードも戻すため）
  const reverseAttr = new Map();
  let translatedCount = 0;
  const cache = new Map();           // 原文 -> 訳（新しく使ったものほど後ろ）
  let cacheLoadedFor = "";
  const inflight = new Map();        // 原文 -> Promise<訳>
  let running = 0;
  let waiters = [];
  let lastError = "";
  let errorStreak = 0;
  let pausedUntil = 0;
  let cacheDirty = false;
  let ready = null;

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

  const siteEnabled = () => siteMatches(location.hostname, settings.sites);

  // ---------- 何を訳すか ----------
  function shouldTranslate(text) {
    const t = text.trim();
    if (t.length < 2 || t.length > 2000) return false;
    if (!/[A-Za-z]{2,}/.test(t)) return false;                     // 英字の語がない（数字・記号だけ）
    if (/[぀-ヿ一-鿿]/.test(t)) return false;     // すでに日本語を含む
    if (keepSet.has(t.toLowerCase())) return false;
    if (/^(https?:\/\/|www\.)\S+$/i.test(t)) return false;          // URL
    if (/^\S+@\S+\.\S+$/.test(t)) return false;                      // メールアドレス
    if (/^[\w-]+(\.[\w-]+)+$/.test(t)) return false;                 // example.com / file.js
    if (/^[A-Za-z0-9]+([-_/.:][A-Za-z0-9]+)+$/.test(t)) return false; // tokyo-night-explosion / src/app
    if (/^[0-9a-f]{7,64}$/i.test(t)) return false;                   // コミットID・ハッシュ
    if (!/\s/.test(t) && t.length >= 16 && /\d/.test(t) && /[A-Za-z]/.test(t)) return false; // トークン・ID
    return true;
  }

  // ---------- 翻訳エンジン ----------
  let translator = null;          // 準備ができた内蔵翻訳
  let translatorPromise = null;   // 準備中
  let cancelClick = null;

  function sourceLang() {
    // lang が無い・日本語なのに英語の文言がある（よくある）・不正な値のときは英語とみなす
    const lang = (document.documentElement.lang || "").toLowerCase().split("-")[0];
    return /^[a-z]{2,3}$/.test(lang) && lang !== "ja" ? lang : "en";
  }

  async function getBuiltinTranslator(myGen) {
    if (!("Translator" in self)) {
      throw new Error(isSecureContext
        ? "このChromeには内蔵の翻訳APIがありません（PC版Chrome 138以降が必要）。設定で「Google翻訳」を選ぶと使えます"
        : "内蔵の翻訳APIは https のページでしか使えません。このページでは設定で「Google翻訳」を選んでください");
    }
    let opts = { sourceLanguage: sourceLang(), targetLanguage: "ja" };
    let avail = await Translator.availability(opts);
    if (avail === "unavailable" && opts.sourceLanguage !== "en") {
      opts = { ...opts, sourceLanguage: "en" };
      avail = await Translator.availability(opts);
    }
    if (avail === "unavailable") throw new Error(`内蔵の翻訳APIは ${opts.sourceLanguage}→ja に対応していません`);
    if (avail !== "available" && !navigator.userActivation?.isActive) {
      // 初回は言語モデルのダウンロードが要り、Chromeはクリックなどの操作を条件にしている
      await askForClick("翻訳モデルを準備する（初回のみ・クリックしてください）");
      if (myGen !== gen) throw new Error("stopped");
    }
    if (avail !== "available") showUi("翻訳モデルを準備しています…", false, false);
    const timeout = new Promise((_, reject) => setTimeout(
      () => reject(new Error("翻訳モデルの準備が5分たっても終わりません。ネットワークと空き容量を確かめてください")), 300000));
    const tr = await Promise.race([Translator.create({
      ...opts,
      monitor(m) {
        m.addEventListener("downloadprogress", (e) => showUi(`翻訳モデルをダウンロード中… ${Math.round(e.loaded * 100)}%`, false, false));
      },
    }), timeout]);
    hideUi();
    return tr;
  }

  async function translateRaw(text, engine, myGen) {
    if (engine === "google") {
      const res = await chrome.runtime.sendMessage({ type: "google-translate", text });
      if (!res?.ok) throw new Error(res?.error || "Google翻訳に失敗しました");
      return res.text;
    }
    if (!translator) {
      if (!translatorPromise) {
        const p = getBuiltinTranslator(myGen).then(
          (t) => { if (translatorPromise === p) translator = t; return t; },
          (e) => { if (translatorPromise === p) translatorPromise = null; throw e; });
        translatorPromise = p;
      }
      await translatorPromise;
      if (myGen !== gen || !translator) throw new Error("stopped");
    }
    return translator.translate(text);
  }

  async function withSlot(fn) {
    if (running >= CONCURRENCY) await new Promise((r) => waiters.push(r));
    running++;
    try { return await fn(); } finally {
      running--;
      waiters.shift()?.();
    }
  }

  function lookup(text) {
    if (dict.has(text)) return dict.get(text);
    if (!cache.has(text)) return undefined;
    const tr = cache.get(text);
    cache.delete(text);     // よく使う訳ほど後ろへ（古いものから捨てる）
    cache.set(text, tr);
    return tr;
  }

  function translate(text) {
    const hit = lookup(text);
    if (hit !== undefined) return Promise.resolve(hit);
    if (inflight.has(text)) return inflight.get(text);
    if (Date.now() < pausedUntil) return Promise.reject(new Error(lastError || "一時停止中"));
    const engine = settings.engine;
    const myGen = gen;
    const p = withSlot(() => {
      if (myGen !== gen) throw new Error("stopped");
      return translateRaw(text, engine, myGen);
    })
      .then((tr) => {
        tr = String(tr ?? "").trim() || text;
        errorStreak = 0;
        if (myGen === gen && engine === settings.engine) remember(text, tr);
        return tr;
      }, (e) => {
        if (e?.message !== "stopped" && ++errorStreak >= 5) {
          pausedUntil = Date.now() + ERROR_PAUSE_MS;
          setTimeout(() => { if (active) collect(document.body); }, ERROR_PAUSE_MS + 100);
        }
        throw e;
      })
      .finally(() => { if (inflight.get(text) === p) inflight.delete(text); });
    inflight.set(text, p);
    return p;
  }

  // ---------- キャッシュ（エンジンごとに chrome.storage.local へ） ----------
  const cacheKey = (engine = settings.engine) => "cache:" + engine;

  async function loadCache() {
    const key = cacheKey();
    if (cacheLoadedFor === key) return;
    cache.clear();
    cacheLoadedFor = key;
    try {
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

  async function saveCache() {
    cacheDirty = false;
    const key = cacheKey();
    try {
      // 他のタブが足した分を消さないよう、保存済みの分とまとめてから書く
      const stored = (await chrome.storage.local.get(key))[key] || {};
      const merged = { ...stored, ...Object.fromEntries(cache) };
      const keys = Object.keys(merged);
      for (const k of keys.slice(0, Math.max(0, keys.length - CACHE_MAX))) delete merged[k];
      await chrome.storage.local.set({ [key]: merged });
    } catch { /* 容量不足や拡張の再読み込み後。メモリだけで動く */ }
  }

  // ---------- DOM ----------
  function splitSpace(s) {
    const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(s);
    return [m[1], m[2], m[3]];
  }

  function enqueue(node) {
    queue.add(node);
    if (!flushScheduled) {
      flushScheduled = true;
      // マイクロタスクで処理する＝描画の前に書けるので、覚えている訳なら英語がちらつかない
      queueMicrotask(flush);
    }
  }

  function collect(root) {
    if (!root) return;
    if (root.nodeType === Node.TEXT_NODE) { enqueue(root); return; }
    if (root.nodeType !== Node.ELEMENT_NODE) return;
    if (root.parentElement?.closest(textSkipSelector)) return;
    walk(root, (n) => enqueue(n));
  }

  // 訳さない場所の下には入らずに、テキストノードと（属性を訳してよい）要素を順に渡す
  function walk(root, fn) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode(n) {
        if (n.nodeType === Node.ELEMENT_NODE && n.matches(textSkipSelector)) {
          // 祖先は通過済みなので、属性を訳してよいかは自分自身だけ見ればよい
          if (!n.matches(skipSelector)) fn(n);
          return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    for (let n = walker.currentNode; n; n = walker.nextNode()) {
      if (n === root && n.nodeType === Node.ELEMENT_NODE && n.matches(textSkipSelector)) {
        if (!n.matches(skipSelector)) fn(n);
        return;
      }
      fn(n);
    }
  }

  function flush() {
    flushScheduled = false;
    const nodes = [...queue];
    queue.clear();
    for (const n of nodes) {
      if (!active || !n.isConnected) continue;
      if (n.nodeType === Node.TEXT_NODE) handleText(n);
      else if (n.nodeType === Node.ELEMENT_NODE && settings.translateAttributes) handleAttrs(n);
    }
  }

  function writeText(node, value, out) {
    const st = textState.get(node);
    textState.set(node, { orig: value, tr: out, changes: st?.changes || 0 });
    if (reverseText.size >= REVERSE_MAX) reverseText.delete(reverseText.keys().next().value);
    reverseText.set(out, value);
    translatedCount++;
    node.nodeValue = out;
  }

  function handleText(node) {
    const value = node.nodeValue;
    let st = textState.get(node);
    if (st && value === st.tr) return;          // 自分が書いた訳
    if (reverseText.has(value)) return;         // 訳済みのノードが複製されたもの
    if (node.parentElement?.closest(textSkipSelector)) return;
    const [lead, core, trail] = splitSpace(value);
    if (!shouldTranslate(core)) return;

    const hit = lookup(core);
    if (hit !== undefined) {                    // 覚えている訳はその場で書く
      if (hit !== core) writeText(node, value, lead + hit + trail);
      return;
    }
    // 1文字ずつ増える表示や時計のように何度も変わるノードは、落ち着くまで待つ・上限を設ける
    if (st) {
      st.changes = (st.changes || 0) + 1;
      if (st.changes > CHURN_LIMIT) return;
      if (st.changes > 2) {
        clearTimeout(st.timer);
        st.timer = setTimeout(() => { if (node.nodeValue === value) requestText(node, value, lead, core, trail); }, SETTLE_MS);
        return;
      }
    } else {
      textState.set(node, (st = { orig: value, tr: null, changes: 0 }));
    }
    requestText(node, value, lead, core, trail);
  }

  function requestText(node, value, lead, core, trail) {
    const myGen = gen;
    translate(core).then((tr) => {
      if (!active || myGen !== gen || node.nodeValue !== value || tr === core) return; // 待っている間に変わった
      writeText(node, value, lead + tr + trail);
    }, reportError);
  }

  function handleAttrs(el) {
    for (const attr of ATTRS) {
      const value = el.getAttribute(attr);
      if (value == null) continue;
      const st = attrState.get(el)?.get(attr);
      if (st && value === st.tr) continue;
      if (reverseAttr.has(value)) continue;
      if (!shouldTranslate(value)) continue;
      const core = value.trim();
      const myGen = gen;
      const write = (tr) => {
        if (!active || myGen !== gen || el.getAttribute(attr) !== value || tr === core) return;
        let m = attrState.get(el);
        if (!m) attrState.set(el, (m = new Map()));
        m.set(attr, { orig: value, tr });
        reverseAttr.set(tr, value);
        el.setAttribute(attr, tr);
      };
      const hit = lookup(core);
      if (hit !== undefined) write(hit);
      else translate(core).then(write, reportError);
    }
  }

  function onMutations(list) {
    for (const m of list) {
      if (m.type === "characterData" || m.type === "attributes") enqueue(m.target);
      else for (const n of m.addedNodes) collect(n);
    }
  }

  // ---------- 開始・停止 ----------
  async function start() {
    if (active) return;
    active = true;
    lastError = "";
    errorStreak = 0;
    pausedUntil = 0;
    await loadCache();
    if (!active) return;
    // GitHub（Turbo）などは <body> ごと差し替えるので <html> から見張る
    observer = new MutationObserver(onMutations);
    observer.observe(document.documentElement, {
      subtree: true, childList: true, characterData: true,
      attributes: true, attributeFilter: ATTRS,
    });
    collect(document.body);
  }

  function stop() {
    if (!active) return;
    active = false;
    gen++;
    observer?.disconnect();
    observer = null;
    queue.clear();
    inflight.clear();
    waiters.splice(0).forEach((r) => r());
    cancelClick?.();
    translatorPromise?.catch(() => {});
    translatorPromise = null;   // 準備待ちは捨て、次の開始で作り直す（準備済みの translator は使い回す）
    restoreAll();
    hideUi();
  }

  // 覚えているノードに加え、複製されたノードや一度外れて戻ったノードも、書いた値から原文を引いて戻す
  function restoreAll() {
    if (!document.body) return;
    walk(document.body, (n) => {
      if (n.nodeType === Node.TEXT_NODE) {
        const st = textState.get(n);
        if (st?.tr != null && n.nodeValue === st.tr) n.nodeValue = st.orig;
        else if (reverseText.has(n.nodeValue)) n.nodeValue = reverseText.get(n.nodeValue);
        textState.delete(n);
        return;
      }
      for (const attr of ATTRS) {
        const v = n.getAttribute(attr);
        if (v == null) continue;
        const st = attrState.get(n)?.get(attr);
        if (st && v === st.tr) n.setAttribute(attr, st.orig);
        else if (reverseAttr.has(v)) n.setAttribute(attr, reverseAttr.get(v));
      }
      attrState.delete(n);
    });
    translatedCount = 0;
  }

  function reportError(e) {
    const msg = e?.message || String(e);
    if (msg === "stopped" || msg === lastError) return;
    lastError = msg;
    console.warn("[Page JA Translator]", msg);
    showUi(msg, true);
  }

  // ---------- 画面右下の小さな表示（閉じた Shadow DOM でページから切り離す） ----------
  let uiHost = null;
  let uiRoot = null;
  let uiTimer = 0;

  function ui() {
    if (uiHost?.isConnected) return uiRoot;
    uiHost = document.createElement("div");
    uiHost.setAttribute("translate", "no");
    uiRoot = uiHost.attachShadow({ mode: "closed" });
    const style = document.createElement("style");
    style.textContent = `
      .box{position:fixed;right:16px;bottom:16px;z-index:2147483647;max-width:320px;padding:8px 12px;
        font:13px/1.5 system-ui,sans-serif;color:#fff;background:#333;border-radius:8px;box-shadow:0 2px 8px #0004}
      .box.err{background:#b00020} button{display:block;font:inherit;cursor:pointer;margin-top:4px}`;
    const box = document.createElement("div");
    box.className = "box";
    box.hidden = true;
    const msg = document.createElement("div");
    msg.className = "msg";
    box.append(msg);
    uiRoot.append(style, box);
    document.documentElement.appendChild(uiHost);
    return uiRoot;
  }

  function showUi(text, isError = false, autoHide = true) {
    const root = ui();
    const box = root.querySelector(".box");
    root.querySelector(".msg").textContent = text;
    box.className = "box" + (isError ? " err" : "");
    box.hidden = false;
    clearTimeout(uiTimer);
    if (autoHide) uiTimer = setTimeout(hideUi, isError ? 8000 : 3000);
  }

  function hideUi() {
    if (!uiRoot) return;
    uiRoot.querySelector(".box").hidden = true;
    uiRoot.querySelector("button")?.remove();
  }

  function askForClick(label) {
    return new Promise((resolve, reject) => {
      showUi("", false, false);
      const box = ui().querySelector(".box");
      box.querySelector("button")?.remove();
      const btn = document.createElement("button");
      btn.textContent = label;
      btn.addEventListener("click", (e) => {
        if (!e.isTrusted) return;   // ページのスクリプトからの click は受けない
        cancelClick = null;
        btn.remove();
        resolve();
      });
      box.appendChild(btn);
      cancelClick = () => { cancelClick = null; btn.remove(); reject(new Error("stopped")); };
    });
  }

  // ---------- 拡張とのやりとり ----------
  chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
    if (msg?.type === "toggle") {
      ready.then(async () => {
        active ? stop() : await start();
        reply({ active });
      });
      return true;
    }
    if (msg?.type === "status") {
      reply({ active, host: location.hostname, translated: translatedCount, error: lastError });
    }
    return false;
  });

  chrome.storage.onChanged.addListener(async (changes, area) => {
    await ready;
    if (area === "local") {
      // 「覚えた訳を消す」
      if (changes[cacheKey()] && !("newValue" in changes[cacheKey()])) { cache.clear(); }
      return;
    }
    if (area !== "sync") return;
    const wasEnabled = siteEnabled();
    const got = await chrome.storage.sync.get(DEFAULT_SETTINGS);
    const wasActive = active;
    const howChanged = Object.keys(changes).some((k) => k !== "sites");
    const engineChanged = got.engine !== settings.engine;
    if (howChanged) stop();   // 訳し方が変わったので、いったん原文に戻す
    applySettings(got);
    if (engineChanged) { translator = null; translatorPromise = null; }
    const nowEnabled = siteEnabled();
    if (wasEnabled !== nowEnabled) {
      // このサイトの自動翻訳が切り替わったときだけ開始・停止する（手動で切り替えたタブは巻き戻さない）
      if (nowEnabled) await start(); else stop();
    } else if (howChanged && wasActive) {
      await start();
    }
  });

  ready = (async () => {
    applySettings(await chrome.storage.sync.get(DEFAULT_SETTINGS));
  })();
  ready.then(() => { if (siteEnabled()) start(); });
})();
