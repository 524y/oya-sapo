# プロトコル

親アプリ、閲覧ページ、サーバーが WebSocket で交換するメッセージの定義です。設計は [docs/design.md](../docs/design.md) の第4章を参照してください。

- 定義と検証処理(TypeScript): [`src/index.ts`](src/index.ts)
- Kotlin と TypeScript の共通のテストデータ: [`testdata/messages.json`](testdata/messages.json)

## 形式

- JSON オブジェクトを1メッセージとし、`v`(初版は `1`)と `type` を必ず含める。
- `callId` は、`viewer.standby`、`viewer.presence`、`call.start` 以外で必須とする。`error` では省略できる。
- 未定義の項目は無視する。クライアントは、未定義の `type` も無視する。
- 1メッセージの上限は 64 KiB とする。
- 死活確認では、クライアントが30秒ごとに文字列 `ping` を送信し、サーバーが `pong` を返す(JSON ではない)。10秒以内に応答がない場合は接続し直す。

## 設計書の表にない項目

| 項目 | 内容 | 必要な理由 |
|---|---|---|
| `call.state`(親・子 → サーバー) | ICE の接続状態。`connected` / `disconnected` | 状態遷移の条件が「ICE 接続完了」「ICE 切断」で、時間制限はサーバーの Alarm で管理する。サーバーは ICE の状態を検知できないため、クライアントからの報告が必要になる |
| `viewer.presence` の `busy` | 別の端末がサポート中 | 「サポート中であること」を、通話を開始する前に表示するため |
| `call.started` の `peerName` | 相手の表示名 | 通話中に相手の名前を常に表示するため |

## 親アプリを実装する際の規則

1. 接続後に受信する `viewer.presence` が `standby: true` かつ `busy: false` の場合に、`call.start` を自動で送信する。通話の終了後に再び受信した場合も同じとする。
2. offer には、音声(`sendrecv`)と映像(`sendonly`)の transceiver を含める。
3. 5秒以内に answer が届かない場合は、offer を再送する。サーバーは、相手の WebSocket が切断されている間のメッセージを保存しない。
4. ICE の状態が変わるたびに `call.state` を送信する。
5. WebSocket の再接続後は、`call.resume` に続けて、最新の `call.state`、`screen.state`、`audio.state` を送信する。通話が終了している場合は `call.ended` が返る。
6. `callId` を失った場合(アプリの再起動など)は、`call.start` を送信する。サーバーは前の通話を終了し、待機中の子との新しい通話を開始する。
7. WebSocket の終了コードが `4001`(新しい接続に置き換え)または `4403`(登録の解除)の場合は、再接続しない。
8. `Authorization: Bearer <端末トークン>` に加えて、アプリを識別する `User-Agent` を送信する。`workers.dev` では、ライブラリの既定の `User-Agent` が Browser Integrity Check で拒否される場合がある。

[`web/test-page/parent.ts`](../web/test-page/parent.ts) は、この規則に沿った親役の実装例です。
