# oya-sapo 設計書

- 作成日: 2026-12-29
- 更新日: 2026-12-29
- 状態: 第1段階の作業順序1〜5(プロトコル、サーバー、閲覧ページ、Android アプリ)は実装済み。Cloudflare へのデプロイ、実機確認は未着手
- 対象: 第1段階(音声通話と画面閲覧)を詳細に、第2段階は概要のみ記載

## 1. 目的と範囲

離れて暮らす親の Android スマートフォンやタブレットを、子がブラウザから音声で案内しながらサポートする。

| 段階 | 提供する機能 |
|---|---|
| 第1段階 | アプリを開くと始まる双方向の音声通話と親の画面の閲覧、端末のペアリング、子のログイン |
| 第2段階 | 子がブラウザで指定した位置を、親の画面にマーカーとして表示 |

### 設計の優先事項

**サポート時の親の操作を最小にする。** 判断や設定が必要な操作は、初期設定で済ませるか、子の側で行う。

### 対象外の機能

次の機能は対象外とする。

- **遠隔操作**: ユーザー補助の権限が必要になる。詐欺対策の制限と Google Play の審査の対象にもなるため、音声とマーカーで案内する。
- **無人での閲覧**: 親がアプリを開いていない間は接続しない。技術的な制約ではなく、親が知らない間に画面が見える状態を避けるためである。
- **録画と録音**: 実装しない。サーバーにも映像と音声を保存しない。
- **プッシュ通知**: 子からの呼び出し(FCM)と、子へのブラウザ通知は実装しない。必要になった時点で再検討する。
- **複数人での同時閲覧**: 1回の通話は親1台と子1人に限定する。

## 2. 全体構成

```mermaid
flowchart LR
    subgraph Parent[親の端末]
        App[Android アプリ<br>Kotlin + WebRTC]
    end
    subgraph CF[Cloudflare]
        W[Worker<br>API と閲覧ページの配信]
        DO[(Durable Object<br>端末・通話の管理)]
        TURN[Realtime TURN<br>中継サーバー]
        W --- DO
    end
    subgraph Child[子の PC・スマートフォン]
        B[ブラウザ]
    end
    App <-->|WebSocket: 接続情報の交換| W
    B <-->|WebSocket: 接続情報の交換| W
    App <==>|WebRTC: 音声と画面| B
    App <-.->|直接通信できない場合| TURN
    B <-.->|直接通信できない場合| TURN
```

| 構成要素 | 採用技術 | 役割 |
|---|---|---|
| 親アプリ | Kotlin、Jetpack Compose、`io.getstream:stream-webrtc-android` | 音声の送受信、画面の取得と送信 |
| 閲覧ページ | TypeScript、Vite | 待機の開始、画面の表示、音声の送受信、端末の管理 |
| サーバー | Cloudflare Workers、Durable Objects(SQLite) | 認証、接続情報の交換、TURN 認証情報の発行 |
| 中継 | Cloudflare Realtime TURN | 端末間で直接通信できない場合の中継 |

### 方式の選定理由

| 方式 | 判定 | 理由 |
|---|---|---|
| Android アプリ + WebRTC | 採用 | エコー除去、遅延の制御、回線に応じた画質調整が WebRTC に含まれる |
| 親側もブラウザだけで実装 | 不採用 | Android 版 Chrome は `getDisplayMedia` に対応していない |
| H.264 を WebSocket で Worker 経由にする | 不採用 | エコー除去と遅延の制御を自作する必要がある |
| Cloudflare Realtime SFU | 不採用 | 1対1の通信では TURN で足りると公式 FAQ に記載されている |

## 3. 利用の流れ

### 親の操作

| 場面 | 親の操作 |
|---|---|
| サポートの開始 | アプリのアイコンをタップする |
| 画面共有の許可 | 自動で表示される確認画面で「開始」をタップする(毎回)。PC で任意の設定を行った端末では不要 |
| 音量の調整 | なし(開始時に自動で設定し、子がブラウザから変更できる) |
| 電話からアプリの通話への切り替え | なし(電話が終了すると自動で切り替わる) |
| サポートの終了 | なし(子が終了する)。親が終了することもできる |

### 初期設定(子が親の端末で行う)

初回だけ行う。PC は使用しない。

1. APK を親の端末に送り(Quick Share、Google ドライブなど)、「不明なアプリのインストール」を許可してインストールする。
2. アプリの案内に沿って、マイク、通知、「他のアプリの上に重ねて表示」を許可する。
3. 「使用していないアプリ」の制限を、設定画面で無効にする。
4. 閲覧ページの「端末を追加」でペアリングコード(8桁)を発行し、親の端末に入力して端末名(例: 母のスマホ)を登録する。
5. アプリのアイコンをホーム画面の見つけやすい位置に置く。
6. 試験通話で音声と画面を確認する。

毎回の「開始」のタップも省略したい端末では、PC で任意の設定を行う(第6章を参照)。

### サポート時

1. 子が閲覧ページで「待機する」を押す。この操作で、ブラウザのマイクと音声再生も有効になる。
2. 電話などで、親にアプリを開くよう伝える。
3. 親がアプリを開くと、**音声通話が自動で始まる。**
4. 続けて画面共有の確認画面が自動で表示される。子が声で案内し、親が「開始」をタップすると画面共有が始まる。
5. 子が「終了」を押す。待機は自動で解除される。

「開始」のボタンの名前は、Android のバージョンによって異なる(Android 13 以前は「今すぐ開始」、Android 15 QPR1 以降は「画面を共有」)。

親が先にアプリを開いた場合は、「○○さんの準備を待っています」と表示し、子が待機を始めた時点で自動的に接続する。子が待機していない間は接続しないため、誤ってアプリを開いても通話は始まらない。

次の場合の動作も定める。

- **マイクの許可がない場合**: 発信せず、画面に「許可する」ボタンを表示する。許可された時点で自動的に発信する。通知や「他のアプリの上に重ねて表示」の許可がない場合は、そのまま発信する。
- **通話していない間にアプリが背面に移動した場合**: サーバーとの接続を切断する。アプリを開き直すと、もう一度接続する。通話中は、背面でも接続を維持する。

## 4. 通信の設計

### 接続の手順

```mermaid
sequenceDiagram
    participant A as 親アプリ
    participant S as Worker / Durable Object
    participant B as 閲覧ページ
    B->>S: WebSocket 接続(Access の JWT)
    B->>S: viewer.standby(true)
    Note over A: 親がアプリを開く
    A->>S: WebSocket 接続(端末トークン)
    S->>A: viewer.presence(待機中)
    A->>S: device.status(不足している設定)
    A->>S: call.start(自動送信)
    S->>A: call.started(iceServers)
    S->>B: call.started(iceServers)
    S->>B: device.status(保存した最新の内容)
    A->>S: rtc.offer
    S->>B: rtc.offer
    B->>S: rtc.answer
    S->>A: rtc.answer
    A-->>B: rtc.ice を双方向に交換(サーバー経由)
    A->>S: call.state(connected)
    B->>S: call.state(connected)
    Note over A,B: 音声通話を開始
    Note over A: 確認画面を自動で表示し、親が許可<br>(任意の設定を行った端末では省略)
    A->>S: screen.state(sharing)
    S->>B: screen.state(sharing)
    Note over A,B: 画面を表示
```

### WebRTC の構成

- `RTCPeerConnection` は1本とし、offer は常に Android 側が作成する。
- 最初の offer に音声(`sendrecv`)と映像(`sendonly`)の両方の transceiver を含める。画面共有の開始時と停止時は `RtpSender.setTrack()` で映像トラックを設定または削除するだけにして、再ネゴシエーションを不要にする。
- WebSocket が切断されても通話は継続する。再接続後に `callId` で通話へ復帰する。

### 回線の切り替えと再接続

ICE restart は、offer を作成する Android 側だけが開始する。契機は次の2つとする。

| 契機 | 検知の方法 | 動作 |
|---|---|---|
| 親の端末の回線が切り替わった(Wi-Fi とモバイル回線の切り替え、圏外からの復帰など) | 既定の回線の通知(`NetworkCallback`)で、前回と異なる回線が通知される | ICE の切断を待たずに、WebSocket を接続し直し、ICE restart を行う |
| 接続を維持できなくなった(子の回線の切り替えを含む) | ICE の状態が `FAILED` になる | ICE restart を行う |

回線の切り替えでは、次の順序で処理する。

1. 切り替え前の回線を使用する WebSocket を破棄し、すぐに接続し直す。破棄しない場合は、応答がないことを死活確認で検知するまで、最大で約40秒かかる。
2. WebSocket の接続を待つ間に、ICE restart の offer を作成し、candidate の収集を始める。
3. WebSocket が接続されると、`device.status`、`call.resume`、最新の状態に続けて、offer と収集済みの candidate を送信する。

- コールバックの登録の直後には、現在の回線が通知される。前回と同じ回線が通知された場合は、ICE restart を行わない。
- 同時に交換する offer は1件に限定する。answer を待つ間に回線がもう一度切り替わった場合は、answer を適用した後に、ICE restart を1回だけ行う。
- 再送した offer に対する2件目の answer は、`ice-ufrag` が適用済みの answer と同じであることで判別し、無視する。ICE restart に対する answer では、`ice-ufrag` が必ず変わる。

### 映像の設定

| 項目 | 初期値 | 補足 |
|---|---|---|
| 解像度 | 短辺 720px | 縦横比は端末の画面に合わせる |
| フレームレート | 最大 15fps | 画面の操作案内には動画の滑らかさが不要 |
| 最大ビットレート | 2 Mbps | 静止画面では自動的に下がる |
| 帯域不足時の優先 | 解像度を維持 | 文字の判読を優先し、フレームレートを下げる |
| コーデック | H.264(ハードウェア)、VP8 の順 | AQUOS sense4 での発熱と遅延を計測して確定する |
| 静止した画面の再送 | 1秒ごと | OS は画面が変化したときだけフレームを生成する。再送しない場合は、子が途中から受信を始めたときやパケットを損失したときに、次に画面が変化するまで映像を表示できない |

### WebSocket のメッセージ

JSON 形式で、共通項目は `v`(プロトコルの版、初版は 1)、`type`、`callId` とする。

| type | 送信元 | 内容 |
|---|---|---|
| `viewer.standby` | 子 | 待機の開始と解除 |
| `viewer.presence` | サーバー | 待機中の子の有無(`standby`)、表示名、別の端末がサポート中かどうか(`busy`)を親に通知 |
| `device.status` | 親 | 不足している設定(`missing`)の報告。空の配列は不足がないことを示す。サーバーは端末ごとに保存し、通話中の子に転送する |
| `call.start` | 親 | 通話の開始を要求。待機中の子がいる場合に自動で送信 |
| `call.started` | サーバー | 通話の成立。`iceServers` と相手の表示名(`peerName`)を含む |
| `call.state` | 親・子 | ICE の接続状態(`connected` / `disconnected`)をサーバーに報告 |
| `call.confirm` / `call.continue` | サーバー / 子 | 継続の確認、継続の応答 |
| `call.end` / `call.ended` | 親・子 / サーバー | 終了の要求、終了の通知(理由を含む) |
| `call.resume` | 親・子 | WebSocket 再接続後の復帰 |
| `rtc.offer` / `rtc.answer` / `rtc.ice` | 親・子 | SDP と ICE candidate の転送 |
| `screen.request` | 子 | 停止した画面共有の再開を依頼 |
| `screen.state` | 親 | `off` / `sharing` と理由 |
| `audio.state` | 親・子 | ミュート、マイク無音、電話中の通知 |
| `audio.volume` | 子 | 親の端末の音量を変更 |
| `error` | サーバー | エラーコード |

#### 不足している設定の通知

`device.status` の `missing` には、次の値を含める。`callId` は付けない。

| 値 | 不足している設定 |
|---|---|
| `microphone` | マイクの許可 |
| `notifications` | 通知の許可(Android 13 以降) |
| `overlay` | 「他のアプリの上に重ねて表示」の許可 |
| `unused_app_restrictions` | 「使用していないアプリ」の制限の無効化 |

- 親アプリは、WebSocket の接続直後(再接続時も含む)に `call.start` と `call.resume` より先に送信し、内容が変わった場合にも送信する。
- サーバーは、通話中の端末から受信した場合に、同じメッセージを子に転送する。子の通話の開始時と復帰時には、保存した最新の内容を送信する。一度も報告していない端末については送信しない。

#### 画面共有の状態の通知

親アプリは、画面共有の状態が変わるたびに `screen.state` を送信する。WebSocket の再接続後は、最新の状態だけを送信する。

| `reason` | 状態 | 次の操作 |
|---|---|---|
| `not_started` | 音声の接続が完了していない | 接続の完了後に、確認画面を自動で表示する |
| `requesting` | 確認画面への回答を待っている | 親が確認画面で回答する |
| `denied` | 親が許可しなかった | 子が `screen.request` で再開を依頼する |
| `stopped_by_device` | 親が端末の操作で共有を停止した | 子が `screen.request` で再開を依頼する |
| `screen_locked` | 画面のロックによって停止した、またはロック中のため開始できない | ロックの解除後に、確認画面を自動で表示する |
| `stopped_by_system` | OS の制限などによって開始できなかった | 子が `screen.request` で再開を依頼する |

- 共有中は `state` を `sharing` とし、`reason` を付けない。
- Android は共有の停止の理由をアプリに通知しないため、停止した時点で端末がロックされているかどうかで `screen_locked` と `stopped_by_device` を区別する。ほかのアプリが画面の録画などを始めたために停止した場合も `stopped_by_device` になる。
- 共有の許可は通話ごとに必要になる。通話が終了すると取得を必ず停止し、子がページを再読み込みした場合の新しい通話でも、確認画面をもう一度表示する。

### 状態遷移

```mermaid
stateDiagram-v2
    [*] --> connecting: call.start
    connecting --> active: ICE 接続完了
    connecting --> ended: 30秒以内に接続できない
    active --> reconnecting: ICE 切断
    reconnecting --> active: ICE restart 成功
    reconnecting --> ended: 60秒経過
    active --> ended: 終了操作・上限時間
    ended --> [*]
```

サーバーは ICE の状態を検知できないため、ICE の接続と切断による遷移と、30秒・60秒の時間制限は、親と子が送信する `call.state` を条件とする。

- `connecting` から `active` へは、親または子のどちらかが `connected` を報告した時点で遷移する。
- `reconnecting` へは、どちらかが `disconnected` を報告した時点で遷移する。切断を報告した側がすべて `connected` を報告すると `active` に戻る。
- 親と子の両方の WebSocket が60秒以上切断された場合は、`call.state` を受信できないため、ICE の状態にかかわらず通話を終了する。片方だけの切断では通話を継続する。

親または子の回線が切断されると、切断された側は、サーバーからの終了の通知を受信できない。画面の取得とマイクの使用を続けないように、**親アプリと閲覧ページも、30秒と60秒の時間制限を ICE の状態から計測し、サーバーの通知を待たずに通話を終了する。** 最初の接続が完了する前に切断を検知した場合は、通話の開始から30秒の制限を継続する。

閲覧ページは、終了と同時にマイクを停止し、サーバーとの接続も終了する。終了した通話には復帰せず、子がもう一度「待機する」を押した時点で待機を始める。親アプリで終了した後に回線が復帰した場合は、次のとおり動作する。

- 終了した通話には復帰しない(`call.resume` を送信しない)。
- アプリが背面にある場合は、サーバーに接続しない。親がアプリを開くと接続する。
- アプリの画面を表示している場合は、自動で接続し直し、子が待機していれば新しい通話を発信する。`connection_lost` で終了すると、通話中だった閲覧ページの待機は解除されるため、子がもう一度「待機する」を押した時点で接続する。サーバーがまだ通話の終了を検知していない場合は、新しい通話に置き換える。

次の場合は、前の通話を終了し、新しい通話に置き換える。どの場合も、置き換えのための親の操作は必要ない。

- 親がアプリを開き直し、`callId` を失った状態で `call.start` を送信した場合。子の待機は維持する。
- 子が通話中のページを再読み込みし、もう一度「待機する」を押した場合。親アプリは、続けて届く `viewer.presence` を受けて `call.start` を送信する。
- 子の切断をサーバーが検知する前に親がアプリを開き、通話が子の古い接続に割り当てられた後で、同じ子が新しい接続から待機を始めた場合。

3つ目の場合を、通話中のページとは別のページで待機した場合と区別するため、閲覧ページは `call.started` を受信するとすぐに `audio.state` を送信する。サーバーは、通話のメッセージを1件も送信していない接続を切断されているとみなし、終了コード `4001` で閉じる。1件でも送信したページの通話は、`connecting` でも置き換えない。

通話のメッセージを送信した後に子の回線が切断された場合は、サーバーが古い接続の切断を検知するまで、ページを開き直しても通話を置き換えない。通話中のページが動作を続けている可能性があるためである。通話は30秒または60秒の時間制限で終了し、その後、待機中のページと自動で接続する。

画面共有の状態(`off` / `sharing`)は通話の状態とは別に管理する。画面共有が止まっても音声通話は継続する。

通話できるのは同時に1台だけとする。別の端末がアプリを開いた場合は、サポート中であることを表示する。

既知の制約として、2台の端末が両方ともアプリの画面を表示している間に、子が通話中のページを再読み込みして待機し直すと、直前とは別の端末と接続する場合がある。待機の通知を受けた両方の端末が発信し、先に届いた方と通話を始めるためである。発生する条件が限られるため、対策は行わない。接続中の端末名は、閲覧ページの通話中の画面で確認できる。目的の端末と接続するには、別の端末のアプリを閉じてから待機し直す。

## 5. サーバーの設計

### エンドポイント

| パス | 認証 | 用途 |
|---|---|---|
| `/` と静的ファイル | Cloudflare Access | 閲覧ページ |
| `/api/viewer/ws` | Access の JWT + `Origin` の検証 | 閲覧ページの WebSocket |
| `/api/viewer/pairing-codes` | Access の JWT | ペアリングコードの発行 |
| `/api/viewer/devices` | Access の JWT | 端末の一覧(不足している設定を含む)、名前の変更、失効 |
| `/api/device/pair` | ペアリングコード + レート制限 | 端末トークンの発行 |
| `/api/device/ws` | 端末トークン(`Authorization` ヘッダー) | 親アプリの WebSocket |

### Durable Object

1家族につき1つの `FamilyHub` を使用する。初版は1家族だけを想定し、固定の名前で生成する。

- WebSocket Hibernation API を使用し、待機中の Duration 課金を発生させない。`setTimeout` は休止を妨げるため、時間制限には Alarm を使用する。
- 子の待機状態は、待機を宣言した WebSocket が接続中であることを条件とする。閲覧ページを閉じると待機は解除される。
- 待機できるのは、子1人につき1ページとする。別のページで待機すると、前のページの WebSocket を終了コード `4001` で閉じる(通話中のページは閉じない)。待機が複数残っていると、通話の終了後に親アプリが自動で再び接続するためである。
- 通話が終了すると、同じ子の別のページの待機も解除する。ただし、`connect_timeout`、`connection_lost`、`viewer_restarted` で終了した場合は、回線の切断後に開き直したページの可能性があるため、通話に参加していないページの待機を維持する。
- 死活確認は `setWebSocketAutoResponse()` で応答する。クライアントは30秒ごとに送信する。サーバーは、最後の死活確認から150秒が経過した子を待機中として扱わない。ブラウザが背面のページのタイマーを1分間隔まで遅らせる場合があるため、余裕を持たせる。
- PC のスリープなどで閲覧ページの処理が停止し、前回の死活確認から90秒以上が経過した場合、閲覧ページは再開した時点で WebSocket を接続し直す。死活確認には Durable Object を休止したまま応答するため、同じ接続で再開しても、サーバーは再開を検知できず、待っている親に待機を通知できないためである。通話中の場合は、WebRTC の接続を維持したまま `call.resume` で復帰する。
- 休止とコードの更新に備え、通話の状態は SQLite に保存する。

| テーブル | 主な列 |
|---|---|
| `devices` | `id`、`name`、`token_hash`、`created_at`、`last_seen_at`、`revoked_at`、`missing`(不足している設定。未報告の場合は `NULL`) |
| `pairing_codes` | `code_hash`、`expires_at`、`failed_attempts` |
| `viewers` | `email`、`display_name`、`last_standby_at` |
| `calls` | `id`、`device_id`、`viewer_email`、`state`、`started_at`、`ended_at`、`end_reason`、ICE の切断と時間制限の時刻、再接続時に再送する画面と音声の状態 |

テーブルに列を追加する場合は、`CREATE TABLE IF NOT EXISTS` では既存のテーブルが変更されないため、`FamilyHub` の起動時に列の有無を確認して `ALTER TABLE` で追加する。

### TURN の認証情報

- 通話の成立時に `generate-ice-servers` を親用と子用に1回ずつ呼び出し、`call.started` で配布する。
- 有効期間(TTL)は4時間とし、通話の上限3時間より長くする。
- 認証情報を取得できない場合は、通話を中止せずに STUN だけで開始し、子に `error`(`turn_unavailable`)で通知する。直接通信で接続できる可能性があるためである。
- `TURN_KEY_ID` と `TURN_KEY_API_TOKEN` は Worker の secret に保存し、アプリとブラウザには渡さない。

## 6. Android アプリの設計

### パッケージ名と対応バージョン

| 項目 | 値 | 理由 |
|---|---|---|
| `applicationId`、`namespace` | `app.oyasapo` | 所有者の決定。配布後は変更できない |
| `minSdk` | 29(Android 10) | AQUOS sense4 の発売時の OS |
| `targetSdk` | 36(Android 16) | 37 にすると、LAN 内の直接通信に `ACCESS_LOCAL_NETWORK` の許可が必要になる |
| ABI | `arm64-v8a`、`armeabi-v7a` | 実機向け |

### 権限

| 権限 | 用途 | 許可の時期 |
|---|---|---|
| `RECORD_AUDIO` | 音声通話 | 初期設定 |
| `POST_NOTIFICATIONS`(Android 13 以降) | 通話中の通知 | 初期設定 |
| `SYSTEM_ALERT_WINDOW` | 終了ボタンの常時表示、背面からの確認画面の表示 | 初期設定 |
| `WAKE_LOCK` | 自動ロックの防止 | マニフェストのみ |
| `FOREGROUND_SERVICE_MICROPHONE`、`FOREGROUND_SERVICE_MEDIA_PROJECTION` | 通話と画面共有の継続 | マニフェストのみ |
| 画面共有の許可 | 画面の取得 | **共有のたび**(任意の設定を行った端末では不要) |

Android 15 以降では、ストア以外からインストールしたアプリの `SYSTEM_ALERT_WINDOW` が「制限付き設定」の対象になるという報告がある。その場合は、アプリ情報の画面で「制限付き設定を許可」を選択してから権限を付与する。権限がない場合は、終了ボタンを通知に表示する。

### 初期設定の案内画面

初回の起動時に、必要な許可を1つずつ表示し、対応する設定画面を開く。すべての許可がそろうまでは、不足している項目を表示する。順序は、マイク、通知、「他のアプリの上に重ねて表示」、「使用していないアプリ」の制限とし、完了後に端末の登録(ペアリングコードの入力)へ進む。

- マイク以外の項目は「あとで設定する」で後回しにできる。端末の制限で許可できない場合も、登録と通話を行えるようにするためである。後回しにした項目は、設定の画面(長押しで開く)と閲覧ページに表示する。設定の画面から、案内をもう一度開ける。
- 案内が完了した後は、許可が取り消されても案内を自動で表示しない。親がアプリを開くだけで通話が始まる動作を優先する。
- 案内の途中でも、通話が始まった場合は通話の画面を表示する。
- Android 11 以降では、「他のアプリの上に重ねて表示」の設定画面を開くと、アプリの一覧が表示される(アプリごとの設定画面を直接開くことはできない)。
- 「使用していないアプリ」の制限のスイッチは、Android 12 以降ではアプリ情報の画面の下部に、Android 11 ではアプリ情報の「権限」の画面にある(Android 11 と 16 のエミュレーターで確認済み)。バージョンに合わせて説明を切り替える。
- Android 15 以降では、「制限付き設定」を許可する手順もあわせて表示する。

Android 11 以降では、数か月使用していないアプリの権限が自動で取り消される。サポート用のアプリは使用間隔が長くなるため、`createManageUnusedAppRestrictionsIntent()` の設定画面を開き、この制限を無効にする。権限が不足している場合や制限が有効な場合は、`device.status`(第4章を参照)で報告する。閲覧ページは、端末の一覧と通話中の画面に、不足している設定、使用できない機能、対処方法を警告として表示する。端末の一覧には、最後に接続した時点の内容を表示する。

### PC での任意の設定(確認画面の省略)

画面共有の確認画面を省略したい端末だけ、PC から次のコマンドを一度実行する。

```bash
adb shell appops set app.oyasapo PROJECT_MEDIA allow
```

- TeamViewer などの遠隔サポートアプリでも使われている方法だが、公式ドキュメントには記載がない。機能するかを実機で確認する。
- アプリの処理は、設定の有無にかかわらず同じとする。設定がない場合や機能しない場合は、Android の確認画面が表示される。
- 画面共有は、**親がアプリを開き、認証済みの子が待機している場合だけ**開始する。共有中は相手の名前と「終了」ボタンを常に表示する。
- 設定後は、親の端末の USB デバッグを無効にする。

### フォアグラウンドサービスの起動順序

1. 通話の開始時(親がアプリを開き、前面にある間)に、`microphone` 型でサービスを開始する。Android 10 には `microphone` 型がないため、型の指定を省略する。
2. `createScreenCaptureIntent()` の結果を受け取ってから、`microphone | mediaProjection` 型で `startForeground()` を再度呼び出す。
3. その後に `getMediaProjection()` を呼び出し、`MediaProjection.Callback` を登録して `VirtualDisplay` を生成する。

Android 14 以降では `createConfigForDefaultDisplay()` を指定し、アプリ単位の共有ではなく画面全体の共有に固定する。

共有だけが停止した場合は、サービスの型を変更しない。背面で `startForeground()` を呼び出すと、OS が拒否する場合があるためである。次にアプリを開いたときに `microphone` 型へ戻す。

許可の結果(Intent)と `MediaProjection` は1回だけ使用する。Android 14 以降では、再利用すると `SecurityException` になる。

### 確認画面の表示

確認画面は、アプリの画面とは別のタスクの透明な Activity(`ScreenConsentActivity`)から開く。親がほかのアプリを操作している間も、アプリの画面を前面に移動せずに、確認画面だけを表示するためである。

| アプリの状態 | 表示方法 |
|---|---|
| 前面にある | 確認画面を直接表示する |
| 背面にあり、`SYSTEM_ALERT_WINDOW` の権限がある | 確認画面を直接表示する。端末の製造元の制限などで3秒以内に表示されない場合は、通知を表示する |
| 背面にあり、権限がない | 通知を表示する。通知のタップで確認画面を開く |

- 回答を待っている間に親がアプリを開いた場合や、子が再開を依頼した場合は、確認画面をもう一度前面に表示する。
- 通話が終了した場合は、確認画面と通知を閉じる。
- 共有が始まると、アプリを背面に移動する。

### 画面取得クラスの自作

ライブラリ付属の `ScreenCapturerAndroid` は使用せず、画面を取得するクラス(`ScreenCapturer`)を自作する。取得したフレームは、WebRTC の `CapturerObserver` に直接渡す。

- **理由**: 版 1.3.10 の `changeCaptureFormat()` は、`VirtualDisplay` を破棄して `createVirtualDisplay()` を再度呼び出す(クラスファイルで確認済み)。Android 14 以降では、同じ `MediaProjection` に対する2回目の呼び出しが `SecurityException` になる。このため、画面の回転に対応できない。
- **対応**: 回転時は `VirtualDisplay.resize()` と `setSurface()` を使用し、`VirtualDisplay` を再利用する。
  - Android 11 以前では、`resize()` の後の映像が変更前の幅で切り抜かれ、画面の一部が黒くなる(Android 11 のエミュレーターで確認済み)。このため、`VirtualDisplay` を作り直す。Android 13 以前では、同じ `MediaProjection` から2回以上作成できる。
- **フレームレート**: 取得したフレームを間引いて最大 15fps にする。画面が静止している間は、最後のフレームを1秒ごとに再送する(第4章を参照)。
- **大きさ**: 短辺を 720px 以下に縮小し、縦横を16の倍数に丸める。ハードウェアのエンコーダーが16の倍数以外に対応していない場合があるためである。

### 自動ロックの防止

通話の開始から終了まで、親の端末が自動ロックされないようにする。Android 15 QPR1 以降では、ロックすると画面共有が終了するためである。

`PowerManager` の `SCREEN_BRIGHT_WAKE_LOCK` を使用する。発信の時点で取得し、通話の終了時に解放する。端末の自動ロックの設定は変更しない。

この API は非推奨であり、公式ドキュメントでは `FLAG_KEEP_SCREEN_ON` の使用が推奨されている。しかし、`FLAG_KEEP_SCREEN_ON` は、設定したウィンドウが表示されている間だけ有効になる。設定アプリの表示中は、OS が終了ボタンのウィンドウを非表示にする(「画面構成」の節を参照)ため、画面が消える。親が設定アプリを操作する場面は多いため、1つの方法ですべての場面に対応できる WakeLock に統一する。

Android 11 のエミュレーターで、自動ロックの時間を15秒に設定し、操作せずに30秒が経過した時点の画面の状態は次のとおりである。

| 表示中の画面 | 終了ボタンのウィンドウの `FLAG_KEEP_SCREEN_ON` | `SCREEN_BRIGHT_WAKE_LOCK` |
|---|---|---|
| アプリの画面 | 消灯 | 点灯 |
| ホーム画面 | 点灯 | 点灯 |
| 設定アプリ | 消灯 | 点灯 |
| 解除した後 | 消灯 | 消灯 |

- 解放の処理に不具合があっても画面が点灯し続けないように、4時間(通話の上限3時間より長い時間)で自動的に解放する。
- 通話していない間(子の待機を待つ間など)は、自動ロックを防止しない。
- 親が電源ボタンを押した場合のロックは防止できない。その場合の動作は次の表のとおりとする。

### Android のバージョンによる動作の違い

| 場面 | Android 14 以前(AQUOS sense4 を含む) | Android 15 以降 |
|---|---|---|
| 電源ボタンによる画面ロック | 共有は継続する | QPR1 以降は OS が共有を終了する(QPR1 より前は左の列と同じ)。ロックの解除後に確認画面を自動で表示する。PC で任意の設定を行った端末では、自動で再開する |
| 通知の内容 | 子に見える | OS が非表示にする |
| パスワードの入力欄 | アプリの実装によっては子に見える | OS が非表示にする |

対面でのサポートと同じ範囲の情報が子に見えることは、許容する。このため、親が画面を隠すための一時停止機能は設けない。

一方、Android 15 以降で OS が非表示にする内容と、銀行アプリなど画面の取得を禁止しているアプリの画面は、子から見えない。パスワードや認証コードの入力は親が自分で行い、子は操作だけを音声で案内する。

### 終了忘れの防止

- 通話中は画面端に「終了」ボタンを常に表示する。
- 通話の開始から60分ごとに、**子の閲覧ページに**継続の確認を表示し、1分以内に応答がなければ共有と通話を終了する。自動ロックを防止しているため、放置すると電池を消費し続けるためである。応答した後に、WebSocket の再接続によって同じ確認が再送された場合、閲覧ページは表示せずにもう一度応答する。
- 子との接続が60秒以上切れた場合は、共有と通話を終了する。サーバーからの通知を受信できない場合も、親アプリと閲覧ページがそれぞれ終了する(第4章の「状態遷移」を参照)。
- 通話の上限は3時間とする。

### 音声

- スピーカーを既定の出力とする。親が画面を見ながら話すためである。
- WebRTC のエコー除去とノイズ抑制を使用する。
- 通話の開始時に、通話音量が小さい場合は最大値の70%まで上げ、終了時に元の値へ戻す。通話中は子がブラウザから変更できる。
- 子のマイクが取り外された場合、閲覧ページは別のマイクに自動で切り替える。使用できるマイクがない場合は、相手に声が届かないことを表示し、マイクが接続された時点で再開する。

### 通常の電話との関係

電話の通話中にアプリを開いた場合は、画面だけを共有する。子は画面が表示されたことを確認してから電話を切る。電話の終了を検知すると、アプリの音声通話へ自動で切り替える。アプリの通話中に電話に応答した場合も、同じ動作とする。

| 検知する状態 | 検知の方法 | 子への通知(`audio.state`) |
|---|---|---|
| 電話の通話中 | `AudioManager` のモードが `MODE_IN_CALL` である。Android 12 以降は `OnModeChangedListener` で通知を受ける。Android 10 と 11 には通知がないため、通話中に1秒ごとに確認する | `inPhoneCall` |
| OS によるマイク入力の無音化 | `AudioRecordingCallback` の `isClientSilenced` | `micSilenced` |

- どちらの検知にも、電話に関する権限(`READ_PHONE_STATE` など)は必要ない。
- アプリが設定するモードは `MODE_IN_COMMUNICATION` のため、電話の `MODE_IN_CALL` と区別できる。
- 電話の通話中は、子の音声の出力を停止し、電話のモード、出力先、音量を変更しない。マイクの録音は停止しない。OS が無音にし、電話の終了後に自動で再開するためである。
- 電話が終了すると、音声フォーカス、モード、スピーカー、音量(まだ調整していない場合)を設定し、子の音声の出力を再開する。
- 着信音が鳴っている間は、親が応答するまで切り替えない。
- ほかのアプリの音声通話(LINE など)は、アプリと同じ `MODE_IN_COMMUNICATION` を使用するため、`inPhoneCall` では通知できない。OS がマイク入力を無音にした場合だけ、`micSilenced` で通知する。
- Android 16 では、電話の通話中に画面共有を始めると、電話の終了時に、共有を停止するかどうかの確認画面を OS が表示する。親が「閉じる」に相当するボタンを押すと、共有を継続する(エミュレーターで確認済み)。アプリからこの確認画面を省略する方法はない。電話より先に共有を始めた場合は表示されない。

### 画面構成

起動後の画面にはボタンを置かず、接続の状態だけを大きな文字で表示する。

| 状態 | 表示 |
|---|---|
| 子が待機していない | 「○○さんの準備を待っています」 |
| 接続中・通話中 | 「○○さんとつながっています。画面が見えています」と「終了」ボタン |
| 通信できない | 「インターネットにつながっていません」 |

「画面が見えています」は、画面共有中だけ表示する。確認画面への回答を待つ間は「○○さんとつながっています」、拒否または停止の後は「○○さんとつながっています。画面は見えていません」と表示する。

画面共有が始まったら、アプリは自動で背面に移動し、親が元の画面をそのまま操作できるようにする。背面でも通話と共有を継続し、相手の名前と「終了」ボタンを画面端に表示する。画面共有が拒否された場合は、背面に移動せずに音声通話を続ける。設定は、親が誤って開かないように長押しで開く。文字サイズは端末の設定に従う。

「終了」ボタンは、画面の右端の、上から4分の1の位置に表示する。ステータスバー、画面上部の検索欄や戻るボタン、画面下部のキーボードとナビゲーションバー、親指で操作する範囲のいずれとも重なりにくい。高さは 48dp 以上とし、名前は1行で表示して長い場合は省略する。ボタンの外側の操作は、背後のアプリに渡す。

設定アプリなど、OS が他のアプリの重ね表示を禁止している画面では、「終了」ボタンは表示されない(Android 11 の設定アプリで確認済み)。この場合は、通知の「終了」またはアプリの画面から終了する。

## 7. セキュリティ

| 想定する脅威 | 対策 |
|---|---|
| 第三者が閲覧ページを開く | Cloudflare Access で、許可したメールアドレスだけにログインを限定する |
| Access を経由しない要求 | Worker でも `Cf-Access-Jwt-Assertion` の署名、`aud`、有効期限を検証する |
| 別サイトからの WebSocket 接続 | `Origin` ヘッダーを検証する |
| ペアリングコードの総当たり | 有効なコードは同時に1件、期限は10分、5回失敗で失効する。レート制限も併用する |
| 端末トークンの漏えい | 256bit の乱数とし、サーバーにはハッシュだけを保存する。閲覧ページから失効できる |
| 通信の傍受 | WebRTC は端末間で暗号化され、TURN の事業者も内容を復号できない |
| 詐欺への悪用 | ペアリング済みの相手とだけ接続する。サポート時に親が番号を読み上げる手順を設けない。共有中は相手の名前を常に表示する |
| 子のアカウントの乗っ取り | 親がアプリを開かない限り接続できない。Access のログインに使うアカウントで2要素認証を有効にする |
| ログからの情報漏えい | トークン、ペアリングコード、SDP、ICE candidate をログに出力しない |

### 子のログイン方法

Cloudflare Access を使用する。毎回、親の端末に表示した番号を入力する方式は、親の操作が増えることと、番号を聞き出した第三者も接続できることから採用しない。

- ログイン方法は、Cloudflare アカウントでのログインか、メールの One-time PIN を使用する。
- セッションの有効期間は最長の1か月とする。
- Zero Trust の初期設定では、無料プランでも支払い情報の登録が必要になる。

### Cloudflare Access の設定上の注意

- Access は**ホスト名単位の self-hosted application** として設定する。Worker 単位の Access は WebSocket に対応しておらず、接続が 403 で拒否される。
- `/api/device/*` は、親アプリが Access にログインできないため、Public path override で公開する。このパスは Worker 側で必ず認証する。`workers.dev` のホスト名で使用できない場合は、該当パスだけを対象とする Bypass の application を追加する。
- 静的ファイルを配信する Worker では `ctx.access` が渡されない。JWT は `jose` で検証する。

## 8. 費用

個人の利用では無料枠に収まる見込みである。

| サービス | 無料枠 | 想定使用量 |
|---|---|---|
| Realtime TURN | 1,000 GB/月(超過分は $0.05/GB) | 画面を 2 Mbps で中継して1時間あたり約 0.9 GB。すべて中継しても月に約 1,100 時間 |
| Durable Objects | 10万リクエスト/日、13,000 GB-s/日 | WebSocket の受信は20件で1リクエスト。1回の通話で数十リクエスト以下 |
| 静的ファイルの配信 | 無制限 | 閲覧ページ |

TURN の課金対象は、TURN サーバーから TURN クライアントへの送信だけである。

## 9. リポジトリの構成

```
/                     Gradle のルート(settings.gradle.kts)
├── app/              Android アプリの画面、サービス、端末の機能の呼び出し
├── call/             通話と画面共有の状態管理(Android に依存しない JVM のモジュール)
├── worker/           Worker と Durable Object(wrangler.jsonc)
├── web/              閲覧ページ
├── protocol/         メッセージの定義と、Kotlin・TypeScript 共通のテストデータ
└── docs/             設計書、設定手順、実機の確認表(device-test.md)
```

- Gradle のプロジェクトをルートに置く。開発環境のセットアップスクリプトは、リポジトリ直下に `settings.gradle.kts` がある場合だけ `local.properties` を生成する。
- 依存ライブラリの取得元には、Google が提供する Maven Central のミラー(`https://maven-central.storage-download.googleapis.com/maven2/`)を先に指定する。クラウドの開発環境では、Maven Central 本体がアクセス制限(429)を返すことがある。

## 10. デプロイと配布

| 対象 | 方法 |
|---|---|
| Worker と閲覧ページ | Workers Builds で GitHub と連携し、`main` への push でデプロイする。API トークンを開発環境に保存しない |
| Android アプリ | 署名済みの APK を作成し、子が親の端末に送り、端末上でインストールする |

- 署名鍵を失うと、インストール済みのアプリを更新できなくなる。リポジトリには含めず、バックアップを保管する。
- 離れて暮らす親の端末を更新する方法は未決定である(第13章を参照)。

### Google の開発者確認への対応

2027年から、Google Play 以外で配布するアプリも、開発者、パッケージ名、署名鍵の登録が必要になる。対象は Android 8 以降の認定端末で、日本での開始日は公式ドキュメントに記載がない。

登録しない場合は、親の端末で開発者向けの設定、再起動、24時間の待機が必要になり、この設定が無効な端末ではアプリの更新も失敗する。親の操作を増やさないため、**限定配布アカウント**で登録する。

- 費用は無料で、身分証明書の提出は不要である。配布できる端末は50台までである。
- `app.oyasapo` と、署名鍵の SHA-256 フィンガープリントを登録する。パッケージ名の登録は原則として先着順のため、署名鍵の作成後すぐに行う。
- 端末ごとに、QR コードまたはリンクによる登録と、端末上での同意が必要になる。日本で適用された後は、第3章の初期設定にこの手順を追加する。
- adb によるインストールは対象外である。

## 11. テスト

| 対象 | 方法 | 実行場所 |
|---|---|---|
| Worker | Vitest で認証、ペアリング、状態遷移、時間制限を確認 | 開発環境 |
| 閲覧ページ | Playwright と疑似カメラ・疑似マイクで、親役のテストページと接続 | 開発環境 |
| Android のロジック | JVM 上の単体テスト | 開発環境 |
| Android の通話と閲覧ページの接続 | JVM 版の WebRTC を使用する親役のプログラムと、実際の閲覧ページを接続する。TCP と UDP を中継し、圏外と回線の切り替えを再現する | 開発環境 |
| サービス、重ね表示、画面の取得の停止 | Robolectric で、サーバーと WebRTC を置き換えて確認 | 開発環境 |
| プロトコル | 共通のテストデータを Kotlin と TypeScript の両方で検証 | 開発環境 |
| 音声、画面共有、権限 | 実機で[確認表](device-test.md)に沿って確認 | 実機のみ |

CI は設定していないため、自動テストは開発環境で手動で実行する。Workers Builds はビルドとデプロイだけを行い、テストは実行しない。

クラウドの開発環境では KVM を使用できず、Android エミュレーターは低速で動作する。画面の遷移、確認画面、映像の表示の有無は確認できるが、音質、フレームレート、遅延は確認できない。低速が原因で ANR が発生するため、`adb shell am set-debug-app app.oyasapo` で判定を無効にしてからアプリを起動する。
音声のエンコードも実時間に間に合わず、未処理の音声がメモリに蓄積するため、1回の通話は5分以内にする。

### 実機で確認する項目

1. Wi-Fi 同士、モバイル回線と Wi-Fi の組み合わせで接続できる。
2. TURN 経由を強制した場合(`iceTransportPolicy: relay`)に接続できる。
3. スピーカー使用時に、子の声が反響しない。
4. 画面の回転後も共有が継続する。
5. 通話中に端末の自動ロックの時間を過ぎても、画面が消えない(設定アプリの表示中を含む)。通話の終了後は自動ロックが元の設定で動作する。
6. 電源ボタンでロックした場合の動作が、第6章の表のとおりになる。
7. アイコンのタップで音声が接続され、「開始」のタップで画面が表示される。端末の再起動後とアプリの更新後も同じ動作になる。
8. 電話の通話中にアプリを開いて画面だけを共有し、電話の終了後にアプリの音声通話へ切り替わる(スピーカーから子の声が聞こえ、マイクの音声が子に届く)。
9. 通話中に Wi-Fi を切断しても、モバイル回線で復帰する。Wi-Fi に戻した場合も復帰する。
10. 通話中に電話に応答した場合、子に電話の通話中であることが表示され、電話の相手の声がアプリの影響を受けずに聞こえる。
11. AQUOS sense4 で30分間共有し、発熱と遅延が許容範囲に収まる。
12. (任意)PC での設定後に、確認画面が省略される。

## 12. 第1段階の実装順序

| 順序 | 作業 | 完了条件 |
|---|---|---|
| 1 | プロトコルの定義、Worker と Durable Object | 単体テストが成功する |
| 2 | 閲覧ページ | 親役のテストページと音声・映像を送受信できる |
| 3 | Android アプリの音声通話とペアリング | 実機とブラウザで通話できる |
| 4 | Android アプリの画面共有と、初期設定の案内画面 | アイコンと「開始」の2タップで、実機の画面をブラウザに表示できる |
| 5 | 自動ロックの防止、時間制限、再接続 | 実機の確認項目がすべて成功する |

### 利用者(リポジトリの所有者)が行う設定

1. Cloudflare のダッシュボードで TURN key を作成し、Worker の secret に登録する。
2. Zero Trust を有効にし、Access の application と Public path override を設定する。
3. Workers Builds で GitHub リポジトリを連携する。
4. Android の署名鍵を作成し、保管する。
5. Google の限定配布アカウントを作成し、パッケージ名と署名鍵を登録する(第10章を参照)。

具体的な手順は [setup.md](setup.md) を参照する。1は手順1と5、2は手順3と4、3は手順2、4は手順7、5は手順8に対応する。

## 13. 未決定事項

| 項目 | 推奨案 | 決定の期限 |
|---|---|---|
| 親の端末の遠隔更新 | 第1段階は手動。その後、Google Play の内部テスト配布を検討する | 第2段階の開始前 |
| 一番新しい端末の機種と OS | Android 15 以降なら、第6章の動作の違いを両方の端末で確認する | 作業順序4の開始前 |

## 14. 根拠と未確認の事項

### 参照した資料

- [Android: Media projection](https://developer.android.com/media/grow/media-projection)
- [Android 14 の動作変更](https://developer.android.com/about/versions/14/behavior-changes-14)
- [Android 15 の動作変更](https://developer.android.com/about/versions/15/behavior-changes-all)
- [Android: Local network permission](https://developer.android.com/privacy-and-security/local-network-permission)
- [Android: フォアグラウンドサービスの型](https://developer.android.com/develop/background-work/services/fgs/service-types)
- [Android: マイク入力の共有](https://developer.android.com/media/platform/sharing-audio-input)
- [Android: 画面を点灯したままにする](https://developer.android.com/develop/background-work/background-tasks/awake/screen-on)
- [Android: PowerManager](https://developer.android.com/reference/android/os/PowerManager)
- [Android: 使用していないアプリの制限](https://developer.android.com/topic/performance/app-hibernation)
- [`PROJECT_MEDIA` の使用例(TeamViewer Community)](https://community.teamviewer.com/English/discussion/105147/have-to-allow-each-time-with-host-app)
- [Android: 開発者確認の FAQ](https://developer.android.com/developer-verification/guides/faq)
- [Android: 限定配布アカウント](https://developer.android.com/developer-verification/guides/limited-distribution)
- [Android: パッケージ名の登録](https://developer.android.com/developer-verification/guides/android-developer-console)
- [Android: アプリケーション ID の規則](https://developer.android.com/build/configure-app-module)
- [Android 15 の制限付き設定(Android Authority)](https://androidauthority.com/android-15-restricted-settings-sideloading-3481098)
- [Cloudflare: TURN の FAQ](https://developers.cloudflare.com/realtime/turn/faq/)
- [Cloudflare: TURN の認証情報](https://developers.cloudflare.com/realtime/turn/generate-credentials/)
- [Cloudflare: Durable Objects の料金](https://developers.cloudflare.com/durable-objects/platform/pricing/)
- [Cloudflare: Durable Objects の WebSocket](https://developers.cloudflare.com/durable-objects/best-practices/websockets/)
- [Cloudflare: Workers の Access](https://developers.cloudflare.com/workers/configuration/cloudflare-access/)
- [Cloudflare: Access のセッション管理](https://developers.cloudflare.com/cloudflare-one/access-controls/access-settings/session-management/)
- [Cloudflare: 特定のパスの公開](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/self-hosted-public-app/)
- [ドコモ: AQUOS sense4 SH-41A のアップデート情報](https://www.docomo.ne.jp/support/product_update/sh41a/index.html)

### 未確認の事項

- 開発者確認の日本での開始日と、インストール済みのアプリへの影響。
- 一度も配布していないパッケージ名を、限定配布アカウントで事前に登録できるか。
- AQUOS sense4 の SIM フリー版(SH-M15)が Android 12 に更新できるか。
- `PROJECT_MEDIA` の許可で確認画面が省略されるか。再起動後と更新後も維持されるか。
- `workers.dev` のホスト名で Public path override を使用できるか。
- 映像の設定値が、AQUOS sense4 の性能と発熱に対して適切か。
- Worker の無料プランの CPU 時間(1リクエスト 10 ms)に、JWT の検証が収まるか。
- Cloudflare Access の無料プランの人数上限。家族での利用なら問題にならない見込みである。
