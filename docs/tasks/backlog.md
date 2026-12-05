# Todo

## 進行中

### 画面の文言を日本語にする拡張
- [x] #14 海外サイト（Cloudflare、GitHubなど）の画面の文言だけを日本語にするChrome拡張を作る → [page-ja-translator/README.md](../../page-ja-translator/README.md)
- [x] #17 Fableのレビュー指摘を直す（ポップアップでサイト名が取れない、複製されたDOMが原文に戻らない、準備ボタン待ちで止めると訳せなくなる、エンジン切替で訳が混ざる、設定の保存漏れ、頻繁に変わる文字、コードエディタやトークンの除外） → [page-ja-translator/docs/logic.md](../../page-ja-translator/docs/logic.md)
- [ ] #15 実機のChromeで、初回のモデルダウンロードが通り、実際に翻訳できることを確かめる（content scriptからAPIが見えることはテストで確認済み。人の確認が前提） → [page-ja-translator/content.js](../../page-ja-translator/content.js)
- [ ] #16 実際のCloudflareダッシュボードとGitHubで、訳さない場所の過不足と、画面の崩れ（Reactのハイドレーション不一致、ページ側が文字で判定している所）がないことを確かめる（人の確認が前提）
- [ ] #18 見えている所から先に訳す（IntersectionObserver）。実機の内蔵翻訳で、大きなページの所要時間を測ってから判断する → [page-ja-translator/content.js](../../page-ja-translator/content.js) → [page-ja-translator/defaults.js](../../page-ja-translator/defaults.js)

### Twitchコメント読み上げ拡張
- [x] #1 Twitchの配信ページでコメントを読み上げるChrome拡張を作る → [twitch-chat-reader/README.md](../../twitch-chat-reader/README.md)
- [ ] #2 実際の配信で、読み上げとゲーム・配信ソフトへの負荷を確かめる（人の確認が前提） → [twitch-chat-reader/README.md](../../twitch-chat-reader/README.md)
- [ ] #3 偽のチャットサーバーを使う自動テストを入れる（テスト用のws依存を追加する前に要確認） → [twitch-chat-reader/docs/logic.md](../../twitch-chat-reader/docs/logic.md)
- [x] #4 ショートカットキーで読み上げの停止とON/OFFを切り替え、OFFにしたときやチャンネルを移ったときは待ち行列も止める → [twitch-chat-reader/background.js](../../twitch-chat-reader/background.js)
- [x] #5 読み上げ前の整形を足す（NGワード、同じ人の連投の制限、wwwなどの繰り返しの圧縮、/meの制御文字と<>の除去、先頭の@名前、表示名での除外） → [twitch-chat-reader/content.js](../../twitch-chat-reader/content.js)
- [x] #6 設定画面の保存を変更確定時だけにし、数値を範囲内に丸める（同期ストレージの書き込み上限で設定が消えるため） → [twitch-chat-reader/popup.js](../../twitch-chat-reader/popup.js)
- [x] #7 混んだときは古い待ちを捨てて最新を読み、待ち件数の数え方を停止・例外・worker停止でもずれない形にする → [twitch-chat-reader/background.js](../../twitch-chat-reader/background.js)
- [x] #8 配信者本人を読まない設定と、読むチャンネルの許可リストを足し、チャンネル名の判定を厳しくする → [twitch-chat-reader/content.js](../../twitch-chat-reader/content.js)
- [x] #9 1件の例外で後続が落ちない、拡張の更新後に読み直す、無通信を検知して張り直す、などの堅牢化 → [twitch-chat-reader/content.js](../../twitch-chat-reader/content.js)
- [ ] #10 OBSで読み上げを配信に乗せる・乗せない設定手順をREADMEに書く（実機での確認が前提） → [twitch-chat-reader/README.md](../../twitch-chat-reader/README.md)
- [ ] #11 実際のTwitchとPCで確かめる：ゲーム操作中にショートカットが効くか、/meでエモートを含むコメントの消し方、配信者ダッシュボードでの接続（人の確認が前提） → [twitch-chat-reader/README.md](../../twitch-chat-reader/README.md)
- [x] #12 読み上げ先に棒読みちゃん（HTTP連携）を選べるようにする → [twitch-chat-reader/README.md](../../twitch-chat-reader/README.md)
- [ ] #13 実際の棒読みちゃんで、ショートカットの停止（/Clear・/Skip）が効くか確かめる（人の確認が前提） → [twitch-chat-reader/background.js](../../twitch-chat-reader/background.js)
- [x] #14 設定画面の「読み上げを止める」が今の1件を飛ばすだけで、次のコメントからまた読んでいたのを、押したらOFF・もう一度で再開するボタンに直す → [twitch-chat-reader/popup.js](../../twitch-chat-reader/popup.js)
- [x] #15 ON/OFFがどちらか分かりにくいので、設定画面の一番上に状態の帯（読み上げ中=緑/停止中=赤）を出し、OFFの間だけ拡張アイコンに赤い「OFF」バッジを付ける → [twitch-chat-reader/popup.js](../../twitch-chat-reader/popup.js)
