# Cloudflare と Android アプリの設定手順

リポジトリの所有者が行う手順です。手順1から8は、最初に1回だけ行います。画面の名称は、手順2から6は2026年12月に実際の画面で確認しました。手順1と、手順7以降の Google の画面は、公式ドキュメントに基づくもので、実際の画面では未確認です。

## 作業の全体像

| 順序 | 作業 | 取得する値 |
|---|---|---|
| 1 | (任意)TURN key を作成する | `TURN_KEY_ID`、`TURN_KEY_API_TOKEN` |
| 2 | Workers Builds で GitHub リポジトリを連携し、初回のデプロイを行う | 閲覧ページのホスト名 |
| 3 | Zero Trust を有効にし、ログイン方法を設定する | `ACCESS_TEAM_DOMAIN` |
| 4 | Access の application と Public path override を設定する | `ACCESS_AUD` |
| 5 | Worker の secret を登録する | - |
| 6 | 動作を確認する | - |
| 7 | Android アプリの署名鍵を作成し、保管する | 署名鍵の SHA-256 フィンガープリント |
| 8 | (任意)Google の限定配布アカウントを作成し、パッケージ名を登録する | - |
| 9 | 配布用の APK を作成し、親の端末にインストールする | - |

手順7と8は、Cloudflare の設定を待たずに行えます。ただし、手順8で所有の証明を求められた場合は、手順9で作成する APK が必要になります。APK の作成には手順2のホスト名を使用するため、先に手順2を完了してください。

手順5が完了するまで、API はすべての要求を拒否します。手順2から4の間は、閲覧ページの画面だけが URL を知っている人に表示されますが、端末の登録や通話はできません。

作業の前に、Cloudflare アカウントの2要素認証を有効にしてください。

## 1. (任意)TURN key を作成する

TURN は、親の端末と閲覧ページが直接通信できない場合に、通信を中継する。省略しても、直接通信できる回線の組み合わせでは通話できる。モバイル回線や一部の Wi-Fi では、直接通信できずに接続に失敗する場合がある。親の家の Wi-Fi で通話を確認してから、後で追加することもできる。

省略する場合は、手順2に進む。

1. [Cloudflare のダッシュボード](https://dash.cloudflare.com/)で **Realtime** > **TURN Server** を開く。
2. TURN key を作成する。名前は `oya-sapo` とする。
3. 表示された key ID と secret を、パスワード管理ツールなどに一時的に保存する。**secret は作成時にしか表示されない。**

## 2. GitHub リポジトリを連携する

先に、作業ブランチを `main` へマージしておきます。

1. **Workers & Pages** を開き、**Create application** を選択する。
2. **Continue with GitHub** を選択し、Cloudflare Workers & Pages の GitHub App に `oya-sapo` リポジトリだけへのアクセスを許可する。
3. リポジトリを選択して **Next** を選択し、次のとおり設定する。**Path**、API token、変数は **Advanced settings** の中にある。

   | 項目 | 値 |
   |---|---|
   | Project name | `oya-sapo`(`worker/wrangler.jsonc` の `name` と一致させる) |
   | Build command | `cd .. && npm ci && npm run build`(最初から入力されている `npm run build` は消す) |
   | Deploy command | `npx wrangler deploy` |
   | Enable Preview builds | 無効(最初は有効)。プレビューの URL は、手順4で設定する Access の対象にならないため |
   | Protect with Cloudflare Access | 無効のまま。Access は手順4で設定する |
   | Path | `/worker` |
   | API token | 新しく作成する。別のプロジェクト用のトークンが選択されている場合に、そのまま使用すると、そのトークンを削除したときに自動のデプロイが失敗する |
   | 変数 | `SKIP_DEPENDENCY_INSTALL` = `1` |

   デプロイの対象のブランチは `main` になる。この画面では選択できない。
4. **Deploy** を選択し、デプロイの完了を待つ。
5. 閲覧ページのホスト名(例: `oya-sapo.<アカウントのサブドメイン>.workers.dev`)を控える。

以後は、`main` に push するたびに自動でデプロイされます。

## 3. Zero Trust を有効にする

1. ダッシュボードで **Zero Trust** を選択する。
2. チーム名を決める。`https://<チーム名>.cloudflareaccess.com` が `ACCESS_TEAM_DOMAIN` の値になる。
3. **Zero Trust Free** プランを選択する。無料プランでも支払い情報の登録が必要になる。
4. ログイン方法を確認する。**Zero Trust** > **Integrations** > **Identity providers** を開く。
   - **Cloudflare**: 最初から追加されている。**Restrict to account members** が有効な場合は、この Cloudflare アカウントのメンバーだけがログインできる。
   - **One-time PIN**: 最初は追加されていない。アカウントのメンバーではない家族もログインする場合は、**Add new identity provider** から追加する。
5. **Zero Trust** > **Access controls** > **Access settings** で、**global session duration** を **1 month** に変更する。同じ Cloudflare アカウントで別の application を使用している場合は、そちらにも影響するため変更せず、手順4の application だけを変更する。

## 4. Access の application を設定する

Worker の **Access** タブにある「Protect this Worker behind Access」は使用しません。Worker 単位の Access は WebSocket に対応しておらず、接続が 403 で拒否されます。

### application の作成

1. **Zero Trust** > **Access controls** > **Applications** で **Create new application** を選択する。
2. **Self-hosted and private** と **Public DNS** が選択されていることを確認し、**Continue with Self-hosted and private** を選択する。
3. **Switch to custom input** を選択し、手順2で控えたホスト名全体を入力する。Path は空欄にする。
4. **Access policies** で、次のポリシーを作成して追加する。

   | 項目 | 値 |
   |---|---|
   | Action | Allow |
   | Include | Emails: 閲覧を許可する人のメールアドレス |

   ログインを許可した人は、自分が登録した端末と、共有された端末だけを使用できる。ほかの人の端末は表示されない。

5. **Accept all available identity providers** をオフにし、使用するログイン方法を選択する。**Cloudflare** だけを選択すると、**Apply instant authentication** が自動でオンになる。
6. **Session Duration** を **1 month** に変更する。
7. **Create** を選択する。
8. 作成した application の **Edit** > **Additional settings** で、**Application Audience (AUD) Tag** をコピーする。これが `ACCESS_AUD` の値になる。

### 親アプリ用のパスの公開

親アプリは Access にログインできないため、`/api/device/*` だけを公開します。このパスは、Worker が端末トークンまたはペアリングコードで認証します。

1. 作成した application の名前を選択し、編集画面を開く。
2. **Destinations** の下にある **Public path overrides** で、**Manage public paths** を選択する。
3. パターンに `/api/device/*` を入力し、**Add path pattern** を選択する。
4. **Apply** を選択した後、application の **Save** を選択する。**保存するまで反映されない。** 保存の後も、約30秒間は以前の設定で動作する場合がある。

### 独自ドメインの追加(任意)

閲覧ページは、独自ドメインでも開けます。親アプリの接続先は、手順2で控えた `workers.dev` のホスト名のままとします。そのため、`wrangler.jsonc` の `workers_dev` は `true` のままにします。

1. Worker `oya-sapo` に、独自ドメインを追加する。
2. 作成済みの application に、追加したホスト名を登録する。application は作り直さない。作り直さなければ、`ACCESS_AUD` は変わらない。
3. 追加したホスト名にも、公開パス `/api/device/*` を登録する。公開パスは、ホスト名ごとの設定である。
4. 手順6の表の内容を、追加したホスト名でも確認する。

## 5. Worker の secret を登録する

**Workers & Pages** > `oya-sapo` > **Settings** > **Runtime variables and secrets** で **Add variable** を選択し、次の項目を登録して **Add … variables and deploy** を選択します。手順1を省略した場合は、`ACCESS_TEAM_DOMAIN` と `ACCESS_AUD` の2件だけを登録します。すべての項目で **Secret** にチェックを入れます。チェックを入れない場合は、次回のデプロイで削除されます。

| Variable name | 値 |
|---|---|
| `ACCESS_TEAM_DOMAIN` | `https://<チーム名>.cloudflareaccess.com` |
| `ACCESS_AUD` | 手順4でコピーした AUD Tag |
| `TURN_KEY_ID` | 手順1の key ID |
| `TURN_KEY_API_TOKEN` | 手順1の secret |

これらの値を、リポジトリ、Issue、チャットに書き込まないでください。

## 6. 動作を確認する

`<ホスト名>` は、手順2で控えたホスト名に置き換えます。

| 確認する内容 | 操作 | 期待する結果 |
|---|---|---|
| 閲覧ページが保護されている | シークレットウィンドウで `https://<ホスト名>/` を開く | Access のログイン画面が表示される |
| 許可していない人がログインできない | 許可していないメールアドレスでログインする | 拒否される |
| 親アプリ用のパスが公開されている | シークレットウィンドウで `https://<ホスト名>/api/device/pair` を開く | ログイン画面ではなく `{"error":"method_not_allowed"}` が表示される |
| Worker の認証が機能している | ログインして閲覧ページを開く | 「登録済みの端末はありません」と表示される |
| ペアリングコードを発行できる | 「端末を追加」を押す | 8桁のコードが表示される |

待機と音声の確認は、手順9で端末を登録した後に行います。端末を登録するまでは、「待機する」は表示されません。

### 期待する結果にならない場合

| 状況 | 原因と対処 |
|---|---|
| 「端末の一覧を取得できませんでした」と表示され、Worker のログに `access_not_configured` がある | `ACCESS_TEAM_DOMAIN` または `ACCESS_AUD` が登録されていない。手順5を確認する |
| 「端末の一覧を取得できませんでした」と表示され、Worker のログに `access_verification_failed` がある | `ACCESS_TEAM_DOMAIN` の値から、ログインを検証するための公開鍵を取得できない。値が `https://` で始まることと、チーム名が手順3で決めた名前と一致することを確認する。`errorName` が `TypeError` の場合は、`https://` が付いていない可能性が高い |
| ログインした直後に「ログインの有効期限が切れました」と表示される | `ACCESS_AUD` の値が誤っているか、`ACCESS_TEAM_DOMAIN` に別のチームの名前を指定している。この場合も、Worker のログに `access_verification_failed` が記録される。application を作り直した場合は AUD Tag も変わる |
| 独自ドメインで「ログインの有効期限が切れました。」と表示される | 追加したホスト名が、Access の application に登録されていない。手順4の「独自ドメインの追加」を確認する |
| 「サーバーに接続しています」から変わらない | Worker 単位の Access が有効になっている可能性がある。Worker の **Access** タブで無効にし、手順4のホスト名単位の設定だけを使用する |
| 接続中に「中継サーバーを使用できません」と表示される | 手順1を省略した場合は、接続が完了するまで表示される。省略していない場合は、Worker のログの `turn_unavailable` を確認する。`status` が 401 または 403 の場合は、`TURN_KEY_ID` と `TURN_KEY_API_TOKEN` の組み合わせが誤っている |
| ビルドが Worker 名の不一致で失敗する | ダッシュボードの Worker 名を `oya-sapo` にする |

ログは、Worker の **Observability** で確認できます。トークン、ペアリングコード、SDP、ICE candidate は記録されません。

## 7. Android アプリの署名鍵を作成する

署名鍵は、アプリの更新が同じ作成者によるものであることを Android が確認するために使用します。**署名鍵を失うと、インストール済みのアプリを更新できなくなり、手順8の登録もやり直しになります。**

1. リポジトリの外に、鍵を保管するディレクトリを作成する。
2. そのディレクトリで次のコマンドを実行する。`keytool` は JDK に含まれる。

   ```bash
   keytool -genkeypair -keystore oyasapo-release.jks -storetype PKCS12 \
     -alias oyasapo -keyalg RSA -keysize 4096 -validity 10000 -dname "CN=oya-sapo"
   ```

3. パスワードを入力する。半角の英数字と記号だけを使用し、パスワード管理ツールで生成して保存する。**`\` は使用しない。** 手順9の `local.properties` では `\` がエスケープ文字として扱われ、パスワードの不一致や読み込みの失敗が発生するためである。
4. SHA-256 フィンガープリントを表示し、控える。手順8で使用する。フィンガープリントは公開しても問題ない。

   ```bash
   keytool -list -v -keystore oyasapo-release.jks -alias oyasapo
   ```

5. `oyasapo-release.jks` を、PC とは別の場所(パスワード管理ツールの添付ファイル、暗号化した USB メモリなど)に**2か所以上**保管する。保管した複製に手順4のコマンドを実行し、同じ値が表示されることを確認する。

鍵とパスワードを、リポジトリ、Issue、チャットに書き込まないでください。`*.jks` と `*.keystore` は `.gitignore` の対象に含まれています。

## 8. (任意)Google の限定配布アカウントで登録する

2027年から、Google Play 以外で配布するアプリにも、開発者とパッケージ名の登録が必要になります。日本での開始日は公表されていません。登録しない場合は、日本で適用された後に、親の端末で1回だけ、再起動と1日の待機を含む設定が必要になります。背景は[設計書](design.md)の第10章を参照してください。

### アカウントの作成

事前に、使用する Google アカウントの2段階認証プロセスを有効にし、連絡用のメールアドレスを用意します。

1. [Android Developer Console](https://android.google.com/developerconsole/developers) を開き、Google アカウントでログインする。
2. アカウントの種類で **limited distribution** を選択する。料金と身分証明書の提出は不要である。限定配布から通常の配布には変更できるが、逆の変更はできない。
3. Google のお支払いプロファイル(氏名と住所)を関連付け、連絡用のメールアドレスを登録する。

### パッケージ名の登録

1. **Packages** のページを開き、パッケージ名に `app.oyasapo` を入力する。
2. 手順7で控えた SHA-256 フィンガープリントを入力する。状態が **In review** になる。
3. 所有の証明を求められた場合は、表示された文字列をファイルに保存し、署名した APK をアップロードする。
   - 文字列を保存するファイルの名前と場所は、画面の指示に従う。APK の assets ディレクトリに含める必要があるため、このリポジトリでは `app/src/main/assets/` に作成する。
   - APK は手順9で作成する。手順2で控えたホスト名が必要になる。
4. 状態が **Registered** になり、メールで通知されるのを待つ。

一度も配布していないパッケージ名を、所有の証明なしで登録できるかは確認できていません。

### 親の端末の登録

登録できる端末は50台までです。日本で登録が必須になるまでは、この操作は不要です。次の手順は、公式ヘルプの検索結果の要約に基づきます。ヘルプの本文は確認できていません。

1. Android Developer Console で端末を追加し、識別用の名前を入力する。
2. 親の端末が手元にある場合は、表示された QR コードを端末で読み取る。手元にない場合は、表示されたリンクを親に送る。リンクの有効期限は7日間である。
3. 親の端末で内容を確認して同意し、表示された認証コードを Android Developer Console に入力する。

## 9. 配布用の APK を作成する

APK は、GitHub Actions または署名鍵を保管している PC で作成します。どちらの場合も、2回目以降の配布では、`app/build.gradle.kts` の `versionCode` を1つ増やし、`versionName` を変更します。`versionCode` が前回以下の場合は、端末での更新に失敗します。

依存ライブラリを追加または更新した場合は、アプリに表示するライセンス(`app/src/main/res/raw/licenses.txt`)も更新します。WebRTC の部分は、`io.github.webrtc-sdk:android` 150.7871.10 に含まれる WebRTC M150 のソースに基づきます。

### GitHub Actions で作成する

最初に1回だけ、署名鍵を保管している PC で次のコマンドを1つずつ実行し、リポジトリの Secrets に登録します。2つ目のコマンドでは、手順7のパスワードの入力を求められます。

```bash
base64 -w0 ~/keys/oya-sapo/oyasapo-release.jks | gh secret set OYASAPO_KEYSTORE_BASE64 --repo 524y/oya-sapo
```

```bash
gh secret set OYASAPO_KEYSTORE_PASSWORD --repo 524y/oya-sapo
```

APK の作成は、毎回次の手順で行います。

1. GitHub のリポジトリで **Actions** > **配布用の APK** を開き、**Run workflow** を選択する。ブランチは `main` とし、この版の変更内容を入力して実行する。
2. 完了すると、[Releases](https://github.com/524y/oya-sapo/releases) に `v<versionName>` が公開され、APK を含む `oya-sapo.zip` が登録される。ログインしていない人もダウンロードできる。

ワークフローは、APK の作成、署名、公開を別々のジョブで行います。署名鍵を使用するのは、署名のジョブだけです。署名が手順7のフィンガープリントと一致しない場合と、同じ `versionName` がリリース済みの場合は、実行が失敗します。サーバーの URL とフィンガープリントは、`.github/workflows/release-apk.yml` に記載しています。

### PC で作成する

必要な開発環境は [README.md](../README.md) を参照してください。

1. リポジトリ直下の `local.properties` に次の内容を追加する。このファイルは `.gitignore` の対象に含まれている。`<ホスト名>` は、手順2で控えたホスト名に置き換える。Windows の場合も、パスの区切りには `/` を使用する。

   ```properties
   oyasapo.serverUrl=https://<ホスト名>
   oyasapo.keystoreFile=/path/to/oyasapo-release.jks
   oyasapo.keystorePassword=<手順7のパスワード>
   oyasapo.keyAlias=oyasapo
   ```

   パスワードをファイルに保存しない場合は、代わりに環境変数で指定する。

   | `local.properties` での名前 | 環境変数 |
   |---|---|
   | `oyasapo.serverUrl` | `OYASAPO_SERVER_URL` |
   | `oyasapo.keystoreFile` | `OYASAPO_KEYSTORE_FILE` |
   | `oyasapo.keystorePassword` | `OYASAPO_KEYSTORE_PASSWORD` |
   | `oyasapo.keyAlias` | `OYASAPO_KEY_ALIAS` |

2. APK を作成する。Windows では `gradlew.bat` を使用する。

   ```bash
   ./gradlew assembleRelease
   ```

3. `app/build/outputs/apk/release/app-release.apk` が作成されたことを確認する。`app-release-unsigned.apk` が作成された場合は、署名鍵の設定が読み込まれていない。
4. 署名を確認する。`apksigner` は、Android SDK の `build-tools/<バージョン>/` にある。表示される SHA-256 の値が、手順7で控えた値と一致することを確認する(区切りの `:` と大文字・小文字の違いは無視する)。

   ```bash
   apksigner verify --print-certs app/build/outputs/apk/release/app-release.apk
   ```

### 親の端末にインストールする

1. 閲覧ページの「アプリの QR コード」を押し、表示された QR コードを親の端末のカメラで読み取って、最新版の ZIP をダウンロードする。QR コードを使用しない場合は、親の端末のブラウザで `https://github.com/524y/oya-sapo/releases/latest/download/oya-sapo.zip` を開く。PC で作成した APK は、Quick Share などで送る。ZIP の場合は、端末の「Files」アプリで開いて「解凍」を押し、「完了」を押した後に、一覧に表示された APK を開いてインストールする。展開の完了の画面で APK の名前を押すと、インストールは始まらず、詳細が表示される。Google Play プロテクトの「アプリのスキャンをおすすめします」が表示された場合は、「アプリをスキャン」を押し、「このアプリは安全です」と表示された後に「インストール」を押す。提供元不明のアプリに関する確認が表示された場合は、使用したアプリからのインストールを許可する。
2. アプリを開き、「はじめの設定」の案内に沿って、次の項目を設定する。設定画面で変更した後に戻るボタンでアプリに戻ると、次の項目に進む。

   | 項目 | 操作 |
   |---|---|
   | マイク | 「許可する」を押し、「アプリの使用時のみ」を選択する |
   | 通知(Android 13 以降) | 「許可する」を押し、通知を許可する |
   | 他のアプリの上に重ねて表示(Android 10 以降) | 「設定画面を開く」を押し、一覧から「おやサポ」を選択してオンにする |
   | 使用していないときの制限の解除 | 「設定画面を開く」を押し、画面をいちばん下まで動かして、「使用していない」で始まるスイッチをオフにする。Android 12 では、「使用されていないアプリ」の下にある「権限を削除して空き容量を増やす」をオフにする。Android 11 では、「権限」を押し、「アプリが使用されていない場合に権限を削除」をオフにする |

   Android 15 以降で「他のアプリの上に重ねて表示」をオンにできない場合は、案内の「アプリ情報を開く」を押し、右上の「︙」から「制限付き設定を許可」を選択した後に、もう一度オンにする。

   マイク以外の項目は「あとで設定する」で後回しにできる。残っている項目は、閲覧ページの端末の一覧に表示される。
3. 閲覧ページの「端末を追加」で発行したコードと、端末名を入力する。
4. 閲覧ページの「登録済みの端末」で、登録した端末の「待機する」を押し、「待機中」と表示されたら、親の端末でアプリを開く。画面共有の確認画面で「開始」(Android のバージョンによっては「今すぐ開始」または「画面を共有」)を押し、双方の声が届くことと、親の端末の画面が閲覧ページに表示されることを確認する。
5. 親の端末の通知の一覧を開いて通話中の通知の「通話終了」を押すか、閲覧ページの「終了」を押して、通話を終了する。通知を許可していない場合は、アプリを開いて「終了」を押す。

残っている設定を行う場合は、アプリの状態の画面を長押しして設定を開きます。

### サポートする人を追加する

1台の端末を、複数の人がサポートできます。先に、追加する人のメールアドレスを手順4のポリシーに追加し、その人が閲覧ページにログインできることを確認してください。手順3の **One-time PIN** または **Restrict to account members** の設定も確認します。

| 方法 | 操作 |
|---|---|
| 閲覧ページだけで追加する | 端末を使用している人が、端末の一覧の「共有」を押し、表示された共有コードを伝える。追加する人は、自分の閲覧ページで「共有コードを入力」を押して入力する |
| 親の端末で追加する(アプリ 0.2.0 以降) | 追加する人が、自分の閲覧ページで「端末を追加」を押す。親の端末のアプリで、状態の画面を長押しして設定を開き、「サポートする人を追加」を押して、表示されたコードを入力する |

- コードは10分以内に1回だけ使用できます。
- 追加した人は、端末名の変更、ほかの人との共有を含め、すべての操作を行えます。共有している人のメールアドレスは、互いの閲覧ページに表示されます。
- 「登録を解除」は、操作した人だけに適用されます。ほかの人が使用できないようにする場合は、次の「使用をやめる人を締め出す」を参照してください。最後の人が解除すると、端末の登録も削除されます。もう一度使用するには、親の端末で「サポートする人を追加」を押し、新しいコードを入力してください。
- 端末を紛失した場合は、全員が「登録を解除」を押してください。
- アプリ 0.1.2 以前では、設定の「登録し直す」でコードを入力すると、別の端末として登録されます。先に、アプリを更新してください。

### 使用をやめる人を締め出す

使用をやめる人がいる場合と、アカウントを乗っ取られた可能性がある場合の手順です。本人の操作は必要ありません。Access のポリシーからメールアドレスを削除するだけでは、発行済みのログインが有効期限(最長1か月)まで使用できます。

1. 閲覧ページの「登録済みの端末」で、対象の人の「共有を解除」を押す。その人の待機と通話は、すぐに終了する。複数の端末を共有している場合は、端末ごとに行う。対象が自分のアカウントの場合は、「登録を解除」を押す。
2. **Zero Trust** > **Access controls** > **Applications** で、手順4で作成した application のポリシーから、対象の人のメールアドレスを削除する。
3. **Zero Trust** > **Team & Resources** > **Users** で対象の人を選択し、**Action** > **Revoke** を選択する。発行済みのログインが取り消される。

手順2より先に手順3を行うと、対象の人がもう一度ログインできます。自分のアカウントが乗っ取られた場合は、先に、ログインに使用するアカウントのパスワードを変更し、手順2を省略して手順3を行ってください。その後、親の端末で「サポートする人を追加」を押し、新しいコードを入力します。

対象の人が、先にほかの人の共有を解除した場合は、手順2と3を行った後に、親の端末の「サポートする人を追加」で登録し直し、対象の人の「共有を解除」を押してください。

## 参照した資料

- [TURN の認証情報](https://developers.cloudflare.com/realtime/turn/generate-credentials/)
- [Workers Builds](https://developers.cloudflare.com/workers/ci-cd/builds/)、[設定項目](https://developers.cloudflare.com/workers/ci-cd/builds/configuration/)、[依存ライブラリの自動インストールの省略](https://developers.cloudflare.com/workers/ci-cd/builds/build-image/)
- [Zero Trust の開始](https://developers.cloudflare.com/cloudflare-one/setup/)、[Cloudflare でのログイン](https://developers.cloudflare.com/cloudflare-one/integrations/identity-providers/cloudflare/)、[One-time PIN](https://developers.cloudflare.com/cloudflare-one/integrations/identity-providers/one-time-pin/)
- [self-hosted application と Public path override](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/self-hosted-public-app/)
- [Worker での Access と WebSocket の制限](https://developers.cloudflare.com/workers/configuration/cloudflare-access/)
- [セッションの有効期間と取り消し](https://developers.cloudflare.com/cloudflare-one/access-controls/access-settings/session-management/)
- [Worker の secret](https://developers.cloudflare.com/workers/configuration/secrets/)
- [Google: 限定配布アカウント](https://developer.android.com/developer-verification/guides/limited-distribution)、[端末の追加(公式ヘルプ。本文は未確認)](https://support.google.com/android-developer-console/answer/17131204)
- [Google: Android Developer Console とパッケージ名の登録](https://developer.android.com/developer-verification/guides/android-developer-console)
- [Google: 開発者確認の FAQ](https://developer.android.com/developer-verification/guides/faq)
