const $ = (id) => document.getElementById(id);
// enabledはチェックボックスではなく上のボタンで切り替える
const FIELDS = Object.keys(DEFAULT_SETTINGS).filter((key) => key !== "enabled");
// 同期ストレージは書き込みが毎分120回までなので、文字入力は打ち終わりを待ってから保存する
const TEXT_SAVE_DELAY_MS = 400;

function showRangeValues() {
  $("rateValue").textContent = `${$("rate").value}倍`;
  $("volumeValue").textContent = `${Math.round($("volume").value * 100)}%`;
}

function showEngineFields() {
  const engine = $("engine").value;
  for (const el of document.querySelectorAll(".chrome")) el.hidden = engine !== "chrome";
  for (const el of document.querySelectorAll(".bouyomi")) el.hidden = engine !== "bouyomi";
}

// 上の帯は「いまどうなっているか」、ボタンの文字は「押すと何が起きるか」。いまOFFなら、押すと再開する
function showEnabled(enabled) {
  $("status").textContent = enabled ? "● 読み上げ中" : "■ 停止中（コメントは読みません）";
  $("status").classList.toggle("on", enabled);
  $("status").classList.toggle("off", !enabled);
  $("toggle").textContent = enabled ? "読み上げを止める" : "読み上げを再開する";
  $("toggle").classList.toggle("off", !enabled);
  $("toggle").dataset.enabled = String(enabled);
  $("toggle").disabled = false;
}

async function showShortcuts() {
  const commands = await chrome.commands.getAll();
  const label = { "toggle-reading": "ON/OFF", "stop-reading": "今の1件を飛ばす" };
  $("shortcuts").textContent = commands
    .filter((c) => label[c.name])
    .map((c) => `${label[c.name]}: ${c.shortcut || "未設定"}`)
    .join("\n");
}

async function init() {
  const voices = await chrome.tts.getVoices();
  for (const v of voices.filter((v) => v.lang?.startsWith("ja"))) {
    $("voiceName").add(new Option(v.voiceName, v.voiceName));
  }
  const s = { ...DEFAULT_SETTINGS, ...(await chrome.storage.sync.get(null)) };
  showEnabled(s.enabled);
  for (const key of FIELDS) {
    const el = $(key);
    if (el.type === "checkbox") el.checked = s[key];
    else el.value = s[key];

    if (el.tagName === "TEXTAREA") {
      let pending = null;
      el.addEventListener("input", () => {
        clearTimeout(pending);
        pending = setTimeout(() => chrome.storage.sync.set({ [key]: el.value }), TEXT_SAVE_DELAY_MS);
      });
      continue;
    }
    el.addEventListener("input", () => { showRangeValues(); showEngineFields(); });
    el.addEventListener("change", () => {
      let value = el.type === "checkbox" ? el.checked : el.value;
      if (el.type === "number" || el.type === "range") {
        value = clampNumber(el.value === "" ? NaN : Number(el.value), Number(el.min), Number(el.max), s[key]);
        el.value = value;
      }
      s[key] = value;
      chrome.storage.sync.set({ [key]: value });
    });
  }
  showRangeValues();
  showEngineFields();
  showShortcuts();
}

$("test").addEventListener("click", async () => {
  $("testResult").textContent = "";
  const result = await chrome.runtime.sendMessage({ type: "test", text: "テストです。コメントをこの声で読み上げます" });
  if (!result?.ok) $("testResult").textContent = result?.error ?? "読み上げに失敗しました";
});
$("toggle").addEventListener("click", () => {
  const next = $("toggle").dataset.enabled !== "true";
  showEnabled(next);
  chrome.runtime.sendMessage({ type: "setEnabled", enabled: next });
});
// 設定画面を開いたままショートカットで切り替えたときも、ボタンの表示を合わせる
chrome.storage.onChanged.addListener((changes) => {
  if ("enabled" in changes) showEnabled(changes.enabled.newValue ?? DEFAULT_SETTINGS.enabled);
});
$("editShortcuts").addEventListener("click", () => chrome.tabs.create({ url: "chrome://extensions/shortcuts" }));
init();
