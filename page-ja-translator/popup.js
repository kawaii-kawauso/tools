const $ = (id) => document.getElementById(id);
const TEXT_KEYS = ["sites", "keep", "dict", "skipSelectors"];
let tab = null;
let host = "";

function hostOf(url) {
  try {
    const u = new URL(url);
    return /^https?:$/.test(u.protocol) ? u.hostname.toLowerCase() : "";
  } catch { return ""; }
}

async function refreshStatus() {
  if (!tab?.id || !host) { $("status").textContent = "このページでは使えません"; return; }
  try {
    const s = await chrome.tabs.sendMessage(tab.id, { type: "status" });
    $("status").className = s.error ? "err" : "";
    $("status").textContent = s.error || (s.active ? `翻訳中（${s.translated}か所）` : "原文のまま");
  } catch {
    $("status").textContent = "ページを再読み込みすると使えます";
  }
}

async function load() {
  [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  host = hostOf(tab?.url || "");
  $("host").textContent = host || "（対象外のページ）";
  const s = await chrome.storage.sync.get(DEFAULT_SETTINGS);
  for (const k of TEXT_KEYS) $(k).value = s[k];
  $("engine").value = s.engine;
  $("translateAttributes").checked = s.translateAttributes;
  $("siteAuto").checked = !!host && settingLines(s.sites).map((x) => x.toLowerCase()).includes(host);
  $("siteAuto").disabled = !host;
  $("googleWarn").hidden = s.engine !== "google";
  refreshStatus();
}

// 同期ストレージは書き込み回数に上限があるので、変更が確定したとき（change）だけ保存する
for (const k of TEXT_KEYS) $(k).addEventListener("change", () => chrome.storage.sync.set({ [k]: $(k).value }));
$("engine").addEventListener("change", () => {
  $("googleWarn").hidden = $("engine").value !== "google";
  chrome.storage.sync.set({ engine: $("engine").value });
});
$("translateAttributes").addEventListener("change", () =>
  chrome.storage.sync.set({ translateAttributes: $("translateAttributes").checked }));

$("siteAuto").addEventListener("change", async () => {
  const { sites } = await chrome.storage.sync.get({ sites: "" });
  let list = settingLines(sites).filter((x) => x.toLowerCase() !== host);
  if ($("siteAuto").checked) list.push(host);
  const value = list.join("\n");
  $("sites").value = value;
  await chrome.storage.sync.set({ sites: value });
  setTimeout(refreshStatus, 300);
});

$("toggle").addEventListener("click", async () => {
  if (!tab?.id) return;
  try { await chrome.tabs.sendMessage(tab.id, { type: "toggle" }); } catch { /* 下で案内 */ }
  setTimeout(refreshStatus, 300);
});

$("clearCache").addEventListener("click", async () => {
  await chrome.storage.local.clear();
  $("clearCache").textContent = "消しました（ページの再読み込みで反映）";
});

$("editShortcuts").addEventListener("click", () => chrome.tabs.create({ url: "chrome://extensions/shortcuts" }));

load();
