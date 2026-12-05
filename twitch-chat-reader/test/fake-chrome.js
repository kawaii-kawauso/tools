// 拡張を実際のChromeなしで動かすための、chrome.* と画面要素の最小限の偽物
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.join(__dirname, "..");
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function makeEvent() {
  const listeners = [];
  return {
    listeners,
    addListener: (fn) => listeners.push(fn),
    fire: (...args) => listeners.map((fn) => fn(...args)),
  };
}

// 保存内容（sync）を持つchrome。同じstoreを渡すと、ブラウザ再起動後に保存が残っている状態を作れる
function makeChrome(store = {}) {
  const log = { speak: [], ttsStop: 0, badgeText: [], badgeColor: [], badgeTextColor: [], messages: [], fetch: [] };
  const chrome = {
    log,
    store,
    storage: {
      onChanged: makeEvent(),
      sync: {
        get: async () => ({ ...store }),
        set: async (items) => {
          const changes = {};
          for (const [k, v] of Object.entries(items)) {
            changes[k] = { oldValue: store[k], newValue: v };
            store[k] = v;
          }
          await flush();
          chrome.storage.onChanged.fire(changes, "sync");
        },
      },
    },
    runtime: { onMessage: makeEvent(), onStartup: makeEvent(), onInstalled: makeEvent(), sendMessage: async (m) => { log.messages.push(m); } },
    commands: { onCommand: makeEvent(), getAll: async () => [] },
    tts: {
      speak: (text, opts) => log.speak.push({ text, opts }),
      stop: () => { log.ttsStop++; },
      getVoices: async () => [],
    },
    action: {
      setBadgeText: ({ text }) => log.badgeText.push(text),
      setBadgeBackgroundColor: ({ color }) => log.badgeColor.push(color),
      setBadgeTextColor: ({ color }) => log.badgeTextColor.push(color),
    },
    tabs: { create: () => {} },
  };
  return chrome;
}

function run(context, file) {
  vm.runInContext(fs.readFileSync(path.join(ROOT, file), "utf8"), context, { filename: file });
}

// service workerを1回起動する（ブラウザ起動・拡張の再読み込みに当たる）
function startBackground(chrome) {
  const context = vm.createContext({
    chrome,
    console,
    setTimeout,
    fetch: async (url) => { chrome.log.fetch.push(url); return { ok: true }; },
  });
  context.importScripts = (...files) => files.forEach((f) => run(context, f));
  run(context, "background.js");
  return context;
}

class FakeElement {
  constructor(id, tag, type) {
    this.id = id;
    this.tagName = tag;
    this.type = type;
    this.value = "";
    this.checked = false;
    this.hidden = false;
    this.disabled = false;
    this.textContent = "";
    this.dataset = {};
    this.min = "";
    this.max = "";
    this.listeners = {};
    const classes = new Set();
    this.classList = {
      contains: (c) => classes.has(c),
      toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)),
    };
  }
  addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); }
  dispatch(type) { (this.listeners[type] ?? []).forEach((fn) => fn({ type })); }
  add() {}
}

// popup.htmlの要素をidごとに偽物にする（属性は popup.html から読む）
function makeDocument() {
  const html = fs.readFileSync(path.join(ROOT, "popup.html"), "utf8");
  const elements = {};
  for (const m of html.matchAll(/<(\w+)([^>]*?)\sid="(\w+)"([^>]*)>/g)) {
    const attrs = m[2] + m[4];
    const type = attrs.match(/type="(\w+)"/)?.[1] ?? (m[1] === "textarea" ? "textarea" : m[1] === "select" ? "select-one" : undefined);
    const el = new FakeElement(m[3], m[1].toUpperCase(), type);
    el.min = attrs.match(/min="([\d.]+)"/)?.[1] ?? "";
    el.max = attrs.match(/max="([\d.]+)"/)?.[1] ?? "";
    if (/\sdisabled/.test(attrs)) el.disabled = true;
    elements[m[3]] = el;
  }
  return {
    elements,
    getElementById: (id) => elements[id],
    querySelectorAll: () => [],
  };
}

function openPopup(chrome) {
  const document = makeDocument();
  const context = vm.createContext({ chrome, console, setTimeout, clearTimeout, document, Option: class {} });
  run(context, "defaults.js");
  run(context, "popup.js");
  return document.elements;
}

module.exports = { makeChrome, startBackground, openPopup, flush };
