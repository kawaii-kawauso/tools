// 設定の既定値と共通の小道具。content.js と popup.js の両方から読む。
const DEFAULT_SETTINGS = {
  // 自動で翻訳するホスト名（1行に1つ）
  sites: "",
  // "builtin" = Chrome内蔵の翻訳API（端末内で翻訳）/ "google" = Google翻訳（文字列を外部へ送る）
  engine: "builtin",
  // そのまま残す言葉（文字列全体が一致したら訳さない。大文字小文字は区別しない）
  keep: "Cloudflare\nWorkers\nPages\nR2\nD1\nKV\nZero Trust\nDNS\nSSL/TLS\nAPI",
  // 自分で決めた訳（「原文=訳」を1行に1つ。文字列全体が一致したときに使う）
  dict: "Account home=アカウントのホーム\nQuick search...=クイック検索...",
  // placeholder / title も訳す
  translateAttributes: true,
  // 訳さない場所（CSSセレクタを1行に1つ）。コード・差分・コミットIDなど、崩れると困る所
  skipSelectors: [
    ".blob-code", ".blob-num", ".react-code-lines", ".react-file-line", ".react-line-number",
    ".diff-table", ".js-file-line", ".commit-sha", ".sha", ".user-mention", ".js-navigation-open",
    "[data-testid=\"tree-view-file-name\"]", ".react-directory-filename-column", ".AppHeader-context-item-label",
    ".markdown-body pre", ".highlight",
  ].join("\n"),
};

function settingLines(value) {
  return String(value ?? "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
}

// "https://github.com/foo" や "*.github.com" と書かれても、ホスト名として比べる
function normalizeSite(line) {
  return line.trim().toLowerCase().replace(/^[a-z]+:\/\//, "").replace(/^\*\./, "").split(/[/:?#]/)[0];
}

// host が sites のどれかと同じか、そのサブドメインなら一致した行を返す
function matchingSites(host, sites) {
  host = String(host || "").toLowerCase();
  return settingLines(sites).filter((line) => {
    const s = normalizeSite(line);
    return !!s && (host === s || host.endsWith("." + s));
  });
}

function siteMatches(host, sites) {
  return matchingSites(host, sites).length > 0;
}

function parseDict(value) {
  const map = new Map();
  for (const line of settingLines(value)) {
    const i = line.indexOf("=");
    if (i > 0) map.set(line.slice(0, i).trim(), line.slice(i + 1).trim());
  }
  return map;
}
