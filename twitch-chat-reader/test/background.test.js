const test = require("node:test");
const assert = require("node:assert/strict");
const { makeChrome, startBackground, flush } = require("./fake-chrome");

const lastBadge = (chrome) => chrome.log.badgeText.at(-1);
const send = (chrome, msg) => new Promise((resolve) => {
  const keepOpen = chrome.runtime.onMessage.listeners.map((fn) => fn(msg, {}, resolve)).some(Boolean);
  if (!keepOpen) resolve();
});

test("ONで起動するとバッジは出ない", async () => {
  const chrome = makeChrome();
  startBackground(chrome);
  await flush();
  assert.equal(lastBadge(chrome), "");
});

test("設定画面のボタンでOFFにすると赤いOFFバッジ、ONに戻すと消える", async () => {
  const chrome = makeChrome();
  startBackground(chrome);
  await send(chrome, { type: "setEnabled", enabled: false });
  await flush();
  assert.equal(lastBadge(chrome), "OFF");
  assert.equal(chrome.log.badgeColor.at(-1), "#d93025");
  assert.equal(chrome.log.badgeTextColor.at(-1), "#ffffff");

  await send(chrome, { type: "setEnabled", enabled: true });
  await flush();
  assert.equal(lastBadge(chrome), "");
});

test("ショートカット（Ctrl+Shift+9）で切り替えてもバッジが合う", async () => {
  const chrome = makeChrome();
  startBackground(chrome);
  await flush();
  await chrome.commands.onCommand.fire("toggle-reading")[0];
  await flush();
  assert.equal(lastBadge(chrome), "OFF");
  await chrome.commands.onCommand.fire("toggle-reading")[0];
  await flush();
  assert.equal(lastBadge(chrome), "");
});

test("OFFのままブラウザ再起動・拡張の再読み込みをしても、起動時にOFFバッジを付け直す", async () => {
  const store = {};
  const before = makeChrome(store);
  startBackground(before);
  await send(before, { type: "setEnabled", enabled: false });
  await flush();

  // 保存内容だけ引き継いで、バッジ表示は空の新しいChrome
  const after = makeChrome(store);
  startBackground(after);
  await flush();
  assert.equal(lastBadge(after), "OFF");

  // onStartup / onInstalled でも付け直す
  after.log.badgeText.length = 0;
  await after.runtime.onStartup.fire()[0];
  assert.equal(lastBadge(after), "OFF");
  after.log.badgeText.length = 0;
  await after.runtime.onInstalled.fire({ reason: "update" })[0];
  assert.equal(lastBadge(after), "OFF");
});

test("ONで保存されていれば、再起動後もバッジは出ない", async () => {
  const chrome = makeChrome({ enabled: true });
  startBackground(chrome);
  await chrome.runtime.onStartup.fire()[0];
  assert.equal(lastBadge(chrome), "");
});

test("OFFにした後に届いたコメントは読まない（停止後0件）", async () => {
  const chrome = makeChrome();
  startBackground(chrome);
  await send(chrome, { type: "speak", text: "1件目" });
  await flush();
  assert.equal(chrome.log.speak.length, 1);

  await send(chrome, { type: "setEnabled", enabled: false });
  await flush();
  const spokenAtOff = chrome.log.speak.length;
  for (let i = 0; i < 5; i++) await send(chrome, { type: "speak", text: `OFF後${i}` });
  await flush();
  assert.equal(chrome.log.speak.length - spokenAtOff, 0);
  assert.ok(chrome.log.ttsStop >= 1);

  await send(chrome, { type: "setEnabled", enabled: true });
  await send(chrome, { type: "speak", text: "再開後" });
  await flush();
  assert.equal(chrome.log.speak.at(-1).text, "再開後");
});
