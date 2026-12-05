const $ = (id) => document.getElementById(id);
const TEXT_KEYS = ["sites", "keep", "dict", "skipSelectors"];
let tab = null;
let host = "";

function showError(msg) {
  $("saveError").textContent = msg;
  $("saveError").hidden = !msg;
}

async function save(obj) {
  try {
    await chrome.storage.sync.set(obj);
    showError("");
  } catch (e) {
    // 同期ストレージは1項目8KBまで。超えると保存されない
    showError(`保存できませんでした（${e.message}）。長すぎる項目を短くしてください`);
  }
}

async function ask(msg) {
  if (!tab?.id) return null;
  try { return await chrome.tabs.sendMessage(tab.id, msg); } catch { return null; }
}

async function refreshStatus() {
  const s = await ask({ type: "status" });
  // タブのURLを読む権限は持たないので、ホスト名はページ側の拡張に教えてもらう
  host = s?.host || "";
  $("host").textContent = host || "（対象外のページ）";
  $("siteAuto").disabled = !host;
  const { sites } = await chrome.storage.sync.get({ sites: DEFAULT_SETTINGS.sites });
  $("siteAuto").checked = !!host && siteMatches(host, sites);
  if (!s) {
    $("status").className = "";
    $("status").textContent = "このページでは使えません（使えるはずのページなら再読み込みしてください）";
    return;
  }
  $("status").className = s.error ? "err" : "";
  $("status").textContent = s.error || (s.active ? `翻訳中（${s.translated}か所）` : "原文のまま");
}

async function load() {
  [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const s = await chrome.storage.sync.get(DEFAULT_SETTINGS);
  for (const k of TEXT_KEYS) $(k).value = s[k];
  $("engine").value = s.engine;
  $("translateAttributes").checked = s.translateAttributes;
  $("googleWarn").hidden = s.engine !== "google";
  await refreshStatus();
}

// 入力のたびに書くと同期ストレージの書き込み上限に当たるので、止まってから少し待って保存する。
// 閉じる直前の入力も落とさないよう、change と画面を閉じるときにもすぐ保存する
const timers = {};
for (const k of TEXT_KEYS) {
  const flush = () => { clearTimeout(timers[k]); timers[k] = 0; save({ [k]: $(k).value }); };
  $(k).addEventListener("input", () => { clearTimeout(timers[k]); timers[k] = setTimeout(flush, 600); });
  $(k).addEventListener("change", flush);
  addEventListener("pagehide", () => { if (timers[k]) flush(); });
}
$("engine").addEventListener("change", () => {
  $("googleWarn").hidden = $("engine").value !== "google";
  save({ engine: $("engine").value });
});
$("translateAttributes").addEventListener("change", () => save({ translateAttributes: $("translateAttributes").checked }));

$("siteAuto").addEventListener("change", async () => {
  const { sites } = await chrome.storage.sync.get({ sites: "" });
  // OFFにするときは、このサイトに当たる行（親ドメインの行も）をすべて外す
  const hits = new Set(matchingSites(host, sites));
  const list = settingLines(sites).filter((x) => !hits.has(x));
  if ($("siteAuto").checked) list.push(host);
  if (!$("siteAuto").checked && hits.size) {
    $("siteNote").textContent = `外した行: ${[...hits].join(", ")}`;
  }
  $("sites").value = list.join("\n");
  await save({ sites: $("sites").value });
  setTimeout(refreshStatus, 300);
});

$("toggle").addEventListener("click", async () => {
  await ask({ type: "toggle" });
  setTimeout(refreshStatus, 300);
});

$("clearCache").addEventListener("click", async () => {
  await chrome.storage.local.clear();
  $("clearCache").textContent = "消しました";
});

$("editShortcuts").addEventListener("click", () => chrome.tabs.create({ url: "chrome://extensions/shortcuts" }));

load();
