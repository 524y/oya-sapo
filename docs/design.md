# oya-sapo 設計書

- 作成日: 2026-12-29
- 更新日: 2026-12-29(プッシュ通知を対象外に変更、自動ロックの防止を追加、一時停止機能を削除)
- 状態: 実装と実機確認は未着手
- 対象: 第1段階(音声通話と画面閲覧)を詳細に、第2段階は概要のみ記載

## 1. 目的と範囲

離れて暮らす親の Android スマートフォンやタブレットを、子がブラウザから音声で案内しながらサポートする。

| 段階 | 提供する機能 |
|---|---|
| 第1段階 | 親が開始する双方向の音声通話、親の画面の閲覧、端末のペアリング、子のログイン |
| 第2段階 | 子がブラウザで指定した位置を、親の画面にマーカーとして表示 |

次の機能は対象外とする。

- **遠隔操作**: ユーザー補助の権限が必要になる。詐欺対策の制限と Google Play の審査の対象にもなるため、音声とマーカーで案内する。
- **無人での閲覧**: Android は画面共有のたびに端末側での許可を求めるため、実現できない。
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
| 閲覧ページ | TypeScript、Vite | 着信の応答、画面の表示、音声の送受信、端末の管理 |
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

### 初期設定(子が親の端末で行う)

1. アプリをインストールする。
2. 子が閲覧ページにログインし、「端末を追加」でペアリングコード(8桁)を発行する。
3. 親の端末にコードを入力し、端末名(例: 母のスマホ)を登録する。
4. マイク、通知、「他のアプリの上に重ねて表示」の権限を許可する。
5. 試験通話で音声と画面を確認する。

### サポート時

1. 親がアプリの「サポートを呼ぶ」ボタンを押す。
2. 子が閲覧ページを開くと着信が表示されるので、「応答」を押す。**この時点で音声通話が始まる。**
3. 子が「画面共有をお願いする」を押すと、親の画面に大きな「画面を見せる」ボタンが表示される。
4. 親がボタンを押し、Android の確認画面で許可する。操作は子が声で案内する。
5. 終了は親と子のどちらからでも行える。

音声を先に接続するのは、毎回必要な許可の操作を声で案内するためである。プッシュ通知は実装しないため、子が閲覧ページを開いていない場合は電話などで連絡する。閲覧ページを開いている間は、着信音を鳴らす。

## 4. 通信の設計

### 接続の手順

```mermaid
sequenceDiagram
    participant A as 親アプリ
    participant S as Worker / Durable Object
    participant B as 閲覧ページ
    A->>S: WebSocket 接続(端末トークン)
    A->>S: call.start
    B->>S: WebSocket 接続(Access の JWT)
    S->>B: call.ringing
    B->>S: call.accept
    S->>A: call.accepted(iceServers)
    S->>B: call.accepted(iceServers)
    A->>S: rtc.offer
    S->>B: rtc.offer
    B->>S: rtc.answer
    S->>A: rtc.answer
    A-->>B: rtc.ice を双方向に交換(サーバー経由)
    Note over A,B: 音声通話を開始
    B->>S: screen.request
    S->>A: screen.request
    Note over A: 親が許可
    A->>S: screen.state(sharing)
    S->>B: screen.state(sharing)
    Note over A,B: 画面を表示
```

### WebRTC の構成

- `RTCPeerConnection` は1本とし、offer は常に Android 側が作成する。
- 最初の offer に音声(`sendrecv`)と映像(`sendonly`)の両方の transceiver を含める。画面共有の開始時は `RtpSender.setTrack()` で映像トラックを設定するだけにして、再ネゴシエーションを不要にする。
- ネットワークの切り替え(Wi-Fi とモバイル回線)では、Android 側から ICE restart を行う。
- WebSocket が切断されても通話は継続する。再接続後に `callId` で通話へ復帰する。

### 映像の設定

| 項目 | 初期値 | 補足 |
|---|---|---|
| 解像度 | 短辺 720px | 縦横比は端末の画面に合わせる |
| フレームレート | 最大 15fps | 画面の操作案内には動画の滑らかさが不要 |
| 最大ビットレート | 2 Mbps | 静止画面では自動的に下がる |
| 帯域不足時の優先 | 解像度を維持 | 文字の判読を優先し、フレームレートを下げる |
| コーデック | H.264(ハードウェア)、VP8 の順 | AQUOS sense4 での発熱と遅延を計測して確定する |

### WebSocket のメッセージ

JSON 形式で、共通項目は `v`(プロトコルの版、初版は 1)、`type`、`callId` とする。

| type | 送信元 | 内容 |
|---|---|---|
| `call.start` | 親 | 通話の開始を要求 |
| `call.ringing` | サーバー | 着信の通知。端末名を含む |
| `call.accept` / `call.decline` | 子 | 応答、拒否 |
| `call.accepted` | サーバー | 通話の成立。`iceServers` を含む |
| `call.end` / `call.ended` | 親・子 / サーバー | 終了の要求、終了の通知(理由を含む) |
| `call.resume` | 親・子 | WebSocket 再接続後の復帰 |
| `rtc.offer` / `rtc.answer` / `rtc.ice` | 親・子 | SDP と ICE candidate の転送 |
| `screen.request` | 子 | 画面共有の依頼 |
| `screen.state` | 親 | `off` / `sharing` と理由 |
| `audio.state` | 親・子 | ミュート、マイク無音の通知 |
| `error` | サーバー | エラーコード |

### 状態遷移

```mermaid
stateDiagram-v2
    [*] --> ringing: call.start
    ringing --> connecting: call.accept
    ringing --> ended: 拒否・取り消し・3分経過
    connecting --> active: ICE 接続完了
    connecting --> ended: 30秒以内に接続できない
    active --> reconnecting: ICE 切断
    reconnecting --> active: ICE restart 成功
    reconnecting --> ended: 60秒経過
    active --> ended: 終了操作・上限時間
    ended --> [*]
```

画面共有の状態(`off` / `sharing`)は通話の状態とは別に管理する。画面共有が止まっても音声通話は継続する。

## 5. サーバーの設計

### エンドポイント

| パス | 認証 | 用途 |
|---|---|---|
| `/` と静的ファイル | Cloudflare Access | 閲覧ページ |
| `/api/viewer/ws` | Access の JWT + `Origin` の検証 | 閲覧ページの WebSocket |
| `/api/viewer/pairing-codes` | Access の JWT | ペアリングコードの発行 |
| `/api/viewer/devices` | Access の JWT | 端末の一覧、名前の変更、失効 |
| `/api/device/pair` | ペアリングコード + レート制限 | 端末トークンの発行 |
| `/api/device/ws` | 端末トークン(`Authorization` ヘッダー) | 親アプリの WebSocket |

### Durable Object

1家族につき1つの `FamilyHub` を使用する。初版は1家族だけを想定し、固定の名前で生成する。

- WebSocket Hibernation API を使用し、待機中の Duration 課金を発生させない。`setTimeout` は休止を妨げるため、時間制限には Alarm を使用する。
- 死活確認は `setWebSocketAutoResponse()` で応答する。
- 休止とコードの更新に備え、通話の状態は SQLite に保存する。

| テーブル | 主な列 |
|---|---|
| `devices` | `id`、`name`、`token_hash`、`created_at`、`last_seen_at`、`revoked_at` |
| `pairing_codes` | `code_hash`、`expires_at`、`failed_attempts` |
| `calls` | `id`、`device_id`、`state`、`started_at`、`ended_at`、`end_reason` |

### TURN の認証情報

- 応答時に `generate-ice-servers` を親用と子用に1回ずつ呼び出し、`call.accepted` で配布する。
- 有効期間(TTL)は4時間とし、通話の上限3時間より長くする。
- `TURN_KEY_ID` と `TURN_KEY_API_TOKEN` は Worker の secret に保存し、アプリとブラウザには渡さない。

## 6. Android アプリの設計

### 対応バージョン

| 項目 | 値 | 理由 |
|---|---|---|
| `minSdk` | 29(Android 10) | AQUOS sense4 の発売時の OS |
| `targetSdk` | 36(Android 16) | 37 にすると、LAN 内の直接通信に `ACCESS_LOCAL_NETWORK` の許可が必要になる |
| ABI | `arm64-v8a`、`armeabi-v7a` | 実機向け |

### 権限

| 権限 | 用途 | 許可の時期 |
|---|---|---|
| `RECORD_AUDIO` | 音声通話 | 初期設定 |
| `POST_NOTIFICATIONS`(Android 13 以降) | 通話中の通知 | 初期設定 |
| `SYSTEM_ALERT_WINDOW` | 終了ボタンの常時表示、自動ロックの防止 | 初期設定 |
| `WAKE_LOCK` | 自動ロックの防止(代替手段) | マニフェストのみ |
| `FOREGROUND_SERVICE_MICROPHONE`、`FOREGROUND_SERVICE_MEDIA_PROJECTION` | 通話と画面共有の継続 | マニフェストのみ |
| 画面共有の許可 | 画面の取得 | **共有のたび** |

Android 15 以降では、ストア以外からインストールしたアプリの `SYSTEM_ALERT_WINDOW` が「制限付き設定」の対象になるという報告がある。その場合は、アプリ情報の画面で「制限付き設定を許可」を選択してから権限を付与する。権限がない場合は、終了ボタンを通知に表示し、自動ロックの防止には WakeLock を使用する。

### フォアグラウンドサービスの起動順序

1. 「サポートを呼ぶ」の操作時(アプリが前面にある間)に、`microphone` 型でサービスを開始する。Android 10 には `microphone` 型がないため、型の指定を省略する。
2. 画面共有の許可を得てから、`microphone | mediaProjection` 型で `startForeground()` を再度呼び出す。
3. その後に `getMediaProjection()` を呼び出し、`MediaProjection.Callback` を登録して `VirtualDisplay` を生成する。

Android 14 以降では `createConfigForDefaultDisplay()` を指定し、アプリ単位の共有ではなく画面全体の共有に固定する。

### 画面取得クラスの自作

ライブラリ付属の `ScreenCapturerAndroid` は使用せず、`VideoCapturer` を自作する。

- **理由**: 版 1.3.10 の `changeCaptureFormat()` は、`VirtualDisplay` を破棄して `createVirtualDisplay()` を再度呼び出す(クラスファイルで確認済み)。Android 14 以降では、同じ `MediaProjection` に対する2回目の呼び出しが `SecurityException` になる。このため、画面の回転に対応できない。
- **対応**: 回転時は `VirtualDisplay.resize()` と `setSurface()` を使用し、`VirtualDisplay` を再利用する。

### 自動ロックの防止

通話の開始から終了まで、親の端末が自動ロックされないようにする。Android 15 QPR1 以降では、ロックすると画面共有が終了し、再度許可が必要になるためである。

| 優先順位 | 方法 | 使用する条件 |
|---|---|---|
| 1 | 終了ボタンのウィンドウに `FLAG_KEEP_SCREEN_ON` を設定する | `SYSTEM_ALERT_WINDOW` の権限がある |
| 2 | `PowerManager` の `SCREEN_BRIGHT_WAKE_LOCK` を取得する | 権限がない、または1の方法が実機で機能しない |

- 通話の終了時に解除し、端末の自動ロックの設定は変更しない。
- 1の方法は、公式ドキュメントでは Activity での使用が推奨されている。サービスが表示するウィンドウで機能するかを実機で確認する。
- 2の方法は非推奨の API のため、代替手段に限定する。
- 親が電源ボタンを押した場合のロックは防止できない。その場合の動作は次の表のとおりとする。

### Android のバージョンによる動作の違い

| 場面 | Android 14 以前(AQUOS sense4 を含む) | Android 15 以降 |
|---|---|---|
| 電源ボタンによる画面ロック | 共有は継続する | QPR1 以降は OS が共有を終了する(QPR1 より前は左の列と同じ)。「もう一度見せる」ボタンを表示し、再度許可を求める |
| 通知の内容 | 子に見える | OS が非表示にする |
| パスワードの入力欄 | アプリの実装によっては子に見える | OS が非表示にする |

対面でのサポートと同じ範囲の情報が子に見えることは、許容する。このため、親が画面を隠すための一時停止機能は設けない。

一方、Android 15 以降で OS が非表示にする内容と、銀行アプリなど画面の取得を禁止しているアプリの画面は、子から見えない。パスワードや認証コードの入力は親が自分で行い、子は操作だけを音声で案内する。

### 終了忘れの防止

- 通話中は画面端に「終了」ボタンを常に表示する。
- 通話の開始から60分ごとに継続の確認を表示し、1分以内に応答がなければ共有と通話を終了する。自動ロックを防止しているため、放置すると電池を消費し続けるためである。
- 子との接続が60秒以上切れた場合は、共有と通話を終了する。
- 通話の上限は3時間とする。

### 音声

- スピーカーを既定の出力とする。親が画面を見ながら話すためである。
- WebRTC のエコー除去とノイズ抑制を使用する。
- 通常の電話の通話中は、OS がアプリのマイク入力を無音にする。`AudioRecordingCallback` で検知し、子に `audio.state` で通知する。
- 電話で話しながら使う場合に備え、アプリの音声を停止して画面だけを共有する設定を用意する。

### 画面構成

操作に迷わないよう、待機画面のボタンは「サポートを呼ぶ」の1つだけにする。設定は、親が誤って開かないように長押しで開く。文字サイズは端末の設定に従う。

## 7. セキュリティ

| 想定する脅威 | 対策 |
|---|---|
| 第三者が閲覧ページを開く | Cloudflare Access で、許可したメールアドレスだけにログインを限定する |
| Access を経由しない要求 | Worker でも `Cf-Access-Jwt-Assertion` の署名、`aud`、有効期限を検証する |
| 別サイトからの WebSocket 接続 | `Origin` ヘッダーを検証する |
| ペアリングコードの総当たり | 有効なコードは同時に1件、期限は10分、5回失敗で失効する。レート制限も併用する |
| 端末トークンの漏えい | 256bit の乱数とし、サーバーにはハッシュだけを保存する。閲覧ページから失効できる |
| 通信の傍受 | WebRTC は端末間で暗号化され、TURN の事業者も内容を復号できない |
| 詐欺への悪用 | ペアリング済みの相手とだけ接続する。共有中は相手の名前を常に表示する |
| ログからの情報漏えい | トークン、ペアリングコード、SDP、ICE candidate をログに出力しない |

### Cloudflare Access の設定上の注意

- Access は**ホスト名単位の self-hosted application** として設定する。Worker 単位の Access は WebSocket に対応しておらず、接続が 403 で拒否される。
- `/api/device/*` は、親アプリが Access にログインできないため、Public path override で公開する。このパスは Worker 側で必ず認証する。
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
├── app/              Android アプリ
├── worker/           Worker と Durable Object(wrangler.jsonc)
├── web/              閲覧ページ
├── protocol/         メッセージの定義と、Kotlin・TypeScript 共通のテストデータ
└── docs/             設計書、設定手順、実機の確認表
```

- Gradle のプロジェクトをルートに置く。開発環境のセットアップスクリプトは、リポジトリ直下に `settings.gradle.kts` がある場合だけ `local.properties` を生成する。
- 依存ライブラリの取得元には、Google が提供する Maven Central のミラー(`https://maven-central.storage-download.googleapis.com/maven2/`)を先に指定する。クラウドの開発環境では、Maven Central 本体がアクセス制限(429)を返すことがある。

## 10. デプロイと配布

| 対象 | 方法 |
|---|---|
| Worker と閲覧ページ | Workers Builds で GitHub と連携し、`main` への push でデプロイする。API トークンを開発環境に保存しない |
| Android アプリ | 署名済みの APK を作成し、子が親の端末にインストールする |

- 署名鍵を失うと、インストール済みのアプリを更新できなくなる。リポジトリには含めず、バックアップを保管する。
- Google の開発者確認は、2027年から対象地域が拡大される予定である。少数の端末に配布する開発者向けの限定配布アカウントで登録する。
- 離れて暮らす親の端末を更新する方法は未決定である(第13章を参照)。

## 11. テスト

| 対象 | 方法 | 実行場所 |
|---|---|---|
| Worker | Vitest で認証、ペアリング、状態遷移、時間制限を確認 | 開発環境、CI |
| 閲覧ページ | Playwright と疑似カメラ・疑似マイクで、親役のテストページと接続 | 開発環境、CI |
| Android のロジック | JVM 上の単体テスト | 開発環境、CI |
| プロトコル | 共通のテストデータを Kotlin と TypeScript の両方で検証 | 開発環境、CI |
| 音声、画面共有、権限 | 実機で確認表に沿って確認 | 実機のみ |

クラウドの開発環境では KVM を使用できず、Android エミュレーターは実用的な速度で動作しない。

### 実機で確認する項目

1. Wi-Fi 同士、モバイル回線と Wi-Fi の組み合わせで接続できる。
2. TURN 経由を強制した場合(`iceTransportPolicy: relay`)に接続できる。
3. スピーカー使用時に、子の声が反響しない。
4. 画面の回転後も共有が継続する。
5. 通話中に端末の自動ロックの時間を過ぎても、画面が消えない。通話の終了後は自動ロックが元の設定で動作する。
6. 電源ボタンでロックした場合の動作が、第6章の表のとおりになる。
7. 通話中に Wi-Fi を切断しても、モバイル回線で復帰する。
8. 通話中に電話を着信した場合、子にマイク無音が通知される。
9. AQUOS sense4 で30分間共有し、発熱と遅延が許容範囲に収まる。

## 12. 第1段階の実装順序

| 順序 | 作業 | 完了条件 |
|---|---|---|
| 1 | プロトコルの定義、Worker と Durable Object | 単体テストが成功する |
| 2 | 閲覧ページ | 親役のテストページと音声・映像を送受信できる |
| 3 | Android アプリの音声通話とペアリング | 実機とブラウザで通話できる |
| 4 | Android アプリの画面共有 | 実機の画面をブラウザに表示できる |
| 5 | 自動ロックの防止、時間制限、再接続 | 実機の確認項目がすべて成功する |

### 利用者(リポジトリの所有者)が行う設定

1. Cloudflare のダッシュボードで TURN key を作成し、Worker の secret に登録する。
2. Zero Trust を有効にし、Access の application と Public path override を設定する。
3. Workers Builds で GitHub リポジトリを連携する。
4. Android の署名鍵を作成し、保管する。

具体的な手順は、作業順序2の完了時に `docs/setup.md` として作成する。

## 13. 未決定事項

| 項目 | 推奨案 | 決定の期限 |
|---|---|---|
| Android のパッケージ名 | 配布後に変更できないため、所有者が指定する | 作業順序3の開始前 |
| 子のログイン方法 | Access のメール認証コード | 作業順序2の完了後 |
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
- [Android: 開発者確認の FAQ](https://developer.android.com/developer-verification/guides/faq)
- [Android 15 の制限付き設定(Android Authority)](https://androidauthority.com/android-15-restricted-settings-sideloading-3481098)
- [Cloudflare: TURN の FAQ](https://developers.cloudflare.com/realtime/turn/faq/)
- [Cloudflare: TURN の認証情報](https://developers.cloudflare.com/realtime/turn/generate-credentials/)
- [Cloudflare: Durable Objects の料金](https://developers.cloudflare.com/durable-objects/platform/pricing/)
- [Cloudflare: Durable Objects の WebSocket](https://developers.cloudflare.com/durable-objects/best-practices/websockets/)
- [Cloudflare: Workers の Access](https://developers.cloudflare.com/workers/configuration/cloudflare-access/)
- [Cloudflare: 特定のパスの公開](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/self-hosted-public-app/)
- [ドコモ: AQUOS sense4 SH-41A のアップデート情報](https://www.docomo.ne.jp/support/product_update/sh41a/index.html)

### 未確認の事項

- AQUOS sense4 の SIM フリー版(SH-M15)が Android 12 に更新できるか。
- サービスが表示するウィンドウで `FLAG_KEEP_SCREEN_ON` が機能するか。
- 映像の設定値が、AQUOS sense4 の性能と発熱に対して適切か。
- Worker の無料プランの CPU 時間(1リクエスト 10 ms)に、JWT の検証が収まるか。
- Cloudflare Access の無料プランの人数上限。家族での利用なら問題にならない見込みである。
