# oya-sapo

離れて暮らす親の Android 端末を、子がブラウザから音声で案内しながらサポートするためのアプリです。

- 設計: [docs/design.md](docs/design.md)
- 作業の再開: [docs/handoff.md](docs/handoff.md)
- Cloudflare の設定と、Android アプリの署名と登録の手順: [docs/setup.md](docs/setup.md)
- プロトコル: [protocol/README.md](protocol/README.md)

## 構成

| ディレクトリ | 内容 |
|---|---|
| `protocol/` | メッセージの定義と、Kotlin・TypeScript 共通のテストデータ |
| `worker/` | Cloudflare Worker と Durable Object |
| `web/` | 子が使用する閲覧ページ |
| `app/` | Android アプリの画面、フォアグラウンドサービス、音声、WebRTC |
| `call/` | Android アプリの通話のロジック。Android に依存しないため、JVM だけでテストできる |
| `device-test/` | adb で端末を操作する、実機の試験のスクリプト。使用方法は [docs/device-test.md](docs/device-test.md) を参照 |

## サーバーと閲覧ページの開発

Node.js 22.19 以降を使用します。

```bash
npm ci
npm run dev         # http://localhost:8787 で起動する(認証と TURN は省略される)
npm run typecheck
npm test            # 単体テスト
npm run test:e2e    # Playwright によるブラウザのテスト
```

`npm run dev` では、親役のテストページを `http://localhost:8787/test-page/parent` で開けます。閲覧ページとは別のブラウザプロファイルで開いてください。

閲覧ページは、`taro@example.com` でログインした状態になります。端末の共有など、2人目の子の操作を確認する場合は、別のブラウザプロファイルで閲覧ページを開き、開発者ツールのコンソールで次の行を実行してから再読み込みします。

```js
document.cookie = "oya-sapo-dev-viewer=hanako@example.com; path=/";
```

Playwright のブラウザがない環境では、先に `npx playwright install chromium` を実行してください。

### 認証の省略

認証を省略する処理は `worker/dev/index.ts` だけにあり、`wrangler.dev.jsonc` を指定した場合にだけ使用されます。本番の entry point(`worker/src/index.ts`)からは参照されず、環境変数で有効にすることもできません。本番の成果物に含まれないことは `worker/test-build/production-bundle.test.ts` で確認しています。

### TURN 経由の強制

閲覧ページを `?relay=1` 付きで開くと、直接通信を使用せず、TURN 経由だけで接続します。設計書の「実機で確認する項目」の2番で使用します。

## Android アプリの開発

JDK 21 と Android SDK(`platforms;android-37.2`)を使用します。Gradle は `./gradlew` が自動でダウンロードします。SDK の場所は、リポジトリ直下の `local.properties` に指定します。Android Studio で開いた場合は自動で作成されます。

```properties
sdk.dir=/opt/android-sdk
```

```bash
./gradlew assembleDebug      # app/build/outputs/apk/debug/app-debug.apk を作成する
./gradlew test               # 単体テスト
./gradlew lint
npm run test:android-e2e     # 通話のロジックを、開発サーバーと Chromium に接続する結合テスト
```

`npm run test:android-e2e` は、通話のロジックを JVM 上で実行し、実際の Worker と閲覧ページに接続して、音声が双方向に届くことと、模擬の画面が閲覧ページに表示されることを確認します。スピーカー、マイク、画面の取得など `app/` の実装は対象に含まれないため、実機で確認します。

### サーバーの URL の指定

接続先はビルド時に指定します。`-P` による指定、`local.properties`、環境変数の順に参照します。

| ビルドの種類 | 指定しない場合 | 平文(`http://`)の接続 |
|---|---|---|
| デバッグ版 | `http://10.0.2.2:8787`(エミュレーターから見た開発用の PC) | 許可する |
| 配布版 | ビルドが失敗する | 許可しない |

| `-P` と `local.properties` での名前 | 環境変数 |
|---|---|
| `oyasapo.serverUrl` | `OYASAPO_SERVER_URL` |

`local.properties` に指定した URL は、デバッグ版にも使用されます。

実機から開発サーバーに接続する場合は、USB デバッグで PC と接続し、次のように実行します。

```bash
npm run dev
adb reverse tcp:8787 tcp:8787
./gradlew installDebug -Poyasapo.serverUrl=http://localhost:8787
```

配布版の作成手順は [docs/setup.md](docs/setup.md) を参照してください。[Releases](https://github.com/524y/oya-sapo/releases) の APK は、リポジトリの所有者のサーバーに接続するため、ほかの方は使用できません。自分のサーバーの URL を指定して作成してください。
