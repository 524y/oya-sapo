# プロトコル

親アプリ、閲覧ページ、サーバーが WebSocket で交換するメッセージの定義です。設計は [docs/design.md](../docs/design.md) の第4章を参照してください。

- 定義と検証処理(TypeScript): [`src/index.ts`](src/index.ts)
- Kotlin と TypeScript の共通のテストデータ: [`testdata/messages.json`](testdata/messages.json)

## 形式

- JSON オブジェクトを1メッセージとし、`v`(初版は `1`)と `type` を必ず含める。
- `callId` は、`viewer.standby`、`viewer.presence`、`device.status`、`call.start` 以外で必須とする。`error` では省略できる。
- 未定義の項目は無視する。クライアントは、未定義の `type` も無視する。
- 1メッセージの上限は 64 KiB とする。
- 死活確認では、クライアントが30秒ごとに文字列 `ping` を送信し、サーバーが `pong` を返す(JSON ではない)。10秒以内に応答がない場合は接続し直す。

## 親アプリを実装する際の規則

1. 接続後に受信する `viewer.presence` が `standby: true` かつ `busy: false` の場合に、`call.start` を自動で送信する。サーバーは、`busy` を常に `false` で送信する(以前の版の親アプリとの互換のため、項目を残している)。通話の終了後に再び受信した場合も同じとする。
2. offer には、音声(`sendrecv`)と映像(`sendonly`)の transceiver を含める。
3. 5秒以内に answer が届かない場合は、offer を再送する。サーバーは、相手の WebSocket が切断されている間のメッセージを保存しない。
4. ICE の状態が変わるたびに `call.state` を送信する。
5. WebSocket の再接続後は、`device.status`(規則9)と `call.resume` に続けて、最新の `call.state`、`screen.state`、`audio.state` を送信する。通話が終了している場合は `call.ended` が返り、続けて `viewer.presence` が届く。
6. `callId` を失った場合(アプリの再起動など)は、`call.start` を送信する。サーバーは前の通話を終了し、待機中の子との新しい通話を開始する。
7. WebSocket の終了コードが `4001`(新しい接続に置き換え)または `4403`(登録の解除)の場合は、再接続しない。閲覧ページも同じとする。端末を使用できる子が残っている場合、登録の解除で閉じるのは、解除した子の接続だけである。閲覧ページだけが受信する `4401`(ログインの有効期限切れ)では、再接続してログインを確認する。
8. `Authorization: Bearer <端末トークン>` に加えて、アプリを識別する `User-Agent` を送信する。`workers.dev` では、ライブラリの既定の `User-Agent` が Browser Integrity Check で拒否される場合がある。
9. WebSocket の接続直後に、`call.start` と `call.resume` より先に `device.status` を送信する。再接続時も同じとし、内容が変わった場合にも送信する。`missing` には、不足している設定を `microphone`、`notifications`、`overlay`、`unused_app_restrictions` で列挙する。不足がない場合も、空の配列を送信する。送信しない場合は、以前に報告した警告が閲覧ページに残る。
10. ICE restart の offer は、前の offer に対する answer を適用した後に送信する。接続の失敗は `connectionState` の `failed` で検知し、失敗するたびに ICE restart を行う。`iceConnectionState` は、接続が回復するまで2回目の `failed` を通知しない場合がある。再送した offer に対する2件目の answer は、`ice-ufrag` が適用済みの answer と同じであることで判別し、無視する。
11. 最初の接続が30秒以内に完了しない場合と、ICE の切断が60秒続いた場合は、`call.ended` を待たずに通話を終了する。端末が圏外の場合は、`call.ended` を受信できないためである。終了した通話に `call.resume` を送信しない。WebSocket が接続中の場合は、続けて届く `viewer.presence` を待ち、子が待機中であれば規則1に従って発信する。
12. 親が「終了」を押した後は、`standby: false` の `viewer.presence` を受信するか、親がアプリを開き直すまで、規則1の自動送信を行わない。別の子が待機中の場合は、通話の終了後も `standby: true` が届くためである。

[`web/test-page/parent.ts`](../web/test-page/parent.ts) は、規則1〜9に沿った親役の実装例です。
