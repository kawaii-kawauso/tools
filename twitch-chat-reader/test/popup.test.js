const test = require("node:test");
const assert = require("node:assert/strict");
const { makeChrome, openPopup, flush } = require("./fake-chrome");

const isOn = (el) => el.status.textContent === "● 読み上げ中" && el.status.classList.contains("on") && !el.status.classList.contains("off");
const isOff = (el) => el.status.textContent.startsWith("■ 停止中") && el.status.classList.contains("off") && !el.status.classList.contains("on");

test("ONなら一番上に緑の「読み上げ中」", async () => {
  const el = openPopup(makeChrome({ enabled: true }));
  await flush();
  assert.ok(isOn(el));
  assert.equal(el.toggle.textContent, "読み上げを止める");
});

test("OFFなら一番上に赤の「停止中」", async () => {
  const el = openPopup(makeChrome({ enabled: false }));
  await flush();
  assert.ok(isOff(el));
  assert.equal(el.toggle.textContent, "読み上げを再開する");
});

test("ボタンを押すとすぐ帯が切り替わり、OFF/ONを送る", async () => {
  const chrome = makeChrome({ enabled: true });
  const el = openPopup(chrome);
  await flush();
  el.toggle.dispatch("click");
  assert.ok(isOff(el));
  assert.deepEqual({ ...chrome.log.messages.at(-1) }, { type: "setEnabled", enabled: false });
  el.toggle.dispatch("click");
  assert.ok(isOn(el));
  assert.deepEqual({ ...chrome.log.messages.at(-1) }, { type: "setEnabled", enabled: true });
});

test("設定画面を開いたままショートカットで切り替えても帯が合う", async () => {
  const chrome = makeChrome({ enabled: true });
  const el = openPopup(chrome);
  await flush();
  await chrome.storage.sync.set({ enabled: false });
  assert.ok(isOff(el));
  await chrome.storage.sync.set({ enabled: true });
  assert.ok(isOn(el));
});
