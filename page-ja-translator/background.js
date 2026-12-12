// Google翻訳への問い合わせ（コンテンツスクリプトからはCORSで直接呼べないため）と、ショートカット。

async function googleTranslate(text) {
  const url = "https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=ja&dt=t&q="
    + encodeURIComponent(text);
  const res = await fetch(url, { credentials: "omit" });
  if (!res.ok) throw new Error(`Google翻訳が ${res.status} を返しました`);
  const type = res.headers.get("content-type") || "";
  if (!type.includes("json")) throw new Error("Google翻訳が制限中です（短時間に送りすぎ）。しばらく待つか、内蔵の翻訳を使ってください");
  const data = await res.json();
  if (data?.[2] === "ja") return text;
  return (data?.[0] || []).map((seg) => seg?.[0] ?? "").join("");
}

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg?.type !== "google-translate") return false;
  googleTranslate(String(msg.text ?? ""))
    .then((text) => reply({ ok: true, text }))
    .catch((e) => reply({ ok: false, error: e.message || String(e) }));
  return true; // 非同期で返す
});

chrome.commands.onCommand.addListener(async (command) => {
  if (command !== "toggle-page") return;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) return;
  try { await chrome.tabs.sendMessage(tab.id, { type: "toggle" }); } catch { /* chrome:// など入れないページ */ }
});
