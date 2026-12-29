# Cloudflare の設定手順

リポジトリの所有者が、最初に1回だけ行う手順です。画面の名称は、2026年12月時点の Cloudflare の公式ドキュメントに基づきます。実際の画面では未確認です。

## 作業の全体像

| 順序 | 作業 | 取得する値 |
|---|---|---|
| 1 | TURN key を作成する | `TURN_KEY_ID`、`TURN_KEY_API_TOKEN` |
| 2 | Workers Builds で GitHub リポジトリを連携し、初回のデプロイを行う | 閲覧ページのホスト名 |
| 3 | Zero Trust を有効にし、ログイン方法を設定する | `ACCESS_TEAM_DOMAIN` |
| 4 | Access の application と Public path override を設定する | `ACCESS_AUD` |
| 5 | Worker の secret を登録する | - |
| 6 | 動作を確認する | - |

手順5が完了するまで、API はすべての要求を拒否します。手順2から4の間は、閲覧ページの画面だけが URL を知っている人に表示されますが、端末の登録や通話はできません。

作業の前に、Cloudflare アカウントの2要素認証を有効にしてください。

## 1. TURN key を作成する

1. [Cloudflare のダッシュボード](https://dash.cloudflare.com/)で **Realtime** > **TURN Server** を開く。
2. TURN key を作成する。名前は `oya-sapo` とする。
3. 表示された key ID と secret を、パスワード管理ツールなどに一時的に保存する。**secret は作成時にしか表示されない。**

## 2. GitHub リポジトリを連携する

先に、作業ブランチを `main` へマージしておきます。

1. **Workers & Pages** を開き、**Create application** を選択する。
2. **GitHub** を選択し、Cloudflare Workers & Pages の GitHub App に `oya-sapo` リポジトリだけへのアクセスを許可する。
3. リポジトリを選択し、次のとおり設定する。

   | 項目 | 値 |
   |---|---|
   | Worker の名前 | `oya-sapo`(`worker/wrangler.jsonc` の `name` と一致させる) |
   | Git branch | `main` |
   | Root directory | `worker` |
   | Build command | `cd .. && npm ci && npm run build` |
   | Deploy command | `npx wrangler deploy` |
   | Build variables | `SKIP_DEPENDENCY_INSTALL` = `1` |

4. **Save and Deploy** を選択し、デプロイの完了を待つ。
5. 作成された Worker の **Settings** > **Build** > **Branch control** で、**Enable Preview Builds** を無効にする。プレビューの URL は、手順4で設定する Access の対象にならないためである。
6. 閲覧ページのホスト名(例: `oya-sapo.<アカウントのサブドメイン>.workers.dev`)を控える。

以後は、`main` に push するたびに自動でデプロイされます。

## 3. Zero Trust を有効にする

1. ダッシュボードで **Zero Trust** を選択する。
2. チーム名を決める。`https://<チーム名>.cloudflareaccess.com` が `ACCESS_TEAM_DOMAIN` の値になる。
3. **Zero Trust Free** プランを選択する。無料プランでも支払い情報の登録が必要になる。
4. ログイン方法を確認する。**Zero Trust** > **Integrations** > **Identity providers** を開く。
   - **Cloudflare**: 最初から追加されている。**Restrict to account members** が有効な場合は、この Cloudflare アカウントのメンバーだけがログインできる。
   - **One-time PIN**: 最初は追加されていない。アカウントのメンバーではない家族もログインする場合は、**Add new identity provider** から追加する。
5. **Zero Trust** > **Access controls** > **Access settings** で、**global session duration** を **1 month** に変更する。

## 4. Access の application を設定する

Worker の **Access** タブにある「Protect this Worker behind Access」は使用しません。Worker 単位の Access は WebSocket に対応しておらず、接続が 403 で拒否されます。

### application の作成

1. **Zero Trust** > **Access controls** > **Applications** で **Create new application** を選択する。
2. **Self-hosted and private** を選択し、**Add public hostname** を選択する。
3. 手順2で控えたホスト名を指定する。Path は空欄にする。`workers.dev` が **Domain** の一覧にない場合は、**Switch to custom input** でホスト名全体を入力する。
4. **Access policies** で、次のポリシーを作成して追加する。

   | 項目 | 値 |
   |---|---|
   | Action | Allow |
   | Include | Emails: 閲覧を許可する家族のメールアドレス |

5. 使用するログイン方法を選択する。
6. **Session Duration** を **1 month** に変更する。
7. **Create** を選択する。
8. 作成した application の **Edit** > **Additional settings** で、**Application Audience (AUD) Tag** をコピーする。これが `ACCESS_AUD` の値になる。

### 親アプリ用のパスの公開

親アプリは Access にログインできないため、`/api/device/*` だけを公開します。このパスは、Worker が端末トークンまたはペアリングコードで認証します。

1. 作成した application の **Edit** > **Destinations** を開く。
2. **Public path overrides** の **Manage public paths** を選択する。
3. パターンに `/api/device/*` を入力し、**Add path pattern** を選択する。
4. **Apply** を選択した後、application の **Save** を選択する。**保存するまで反映されない。**

`workers.dev` のホスト名で Public path override を使用できない場合は、代わりに次の application を追加します。

| 項目 | 値 |
|---|---|
| 種類 | Self-hosted and private |
| ホスト名 | 閲覧ページと同じホスト名 |
| Path | `api/device/*` |
| ポリシーの Action | Bypass |
| ポリシーの Include | Everyone |

## 5. Worker の secret を登録する

**Workers & Pages** > `oya-sapo` > **Settings** > **Variables and Secrets** で **Add** を選択し、次の4件を登録して **Deploy** を選択します。種類はすべて **Secret** とします。種類を Text にすると、次回のデプロイで削除されます。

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
| WebSocket が接続できる | 「待機する」を押す | 「サーバーに接続しています」から「待機中」に変わる |
| ペアリングコードを発行できる | 「端末を追加」を押す | 8桁のコードが表示される |

音声と画面の確認は、Android アプリの完成後に行います。

### 期待する結果にならない場合

| 状況 | 原因と対処 |
|---|---|
| 「端末の一覧を取得できませんでした」と表示される | Worker のログに `access_not_configured` がある場合は、`ACCESS_TEAM_DOMAIN` または `ACCESS_AUD` が登録されていない。手順5を確認する |
| ログインした直後に「ログインの有効期限が切れました」と表示される | `ACCESS_TEAM_DOMAIN` または `ACCESS_AUD` の値が誤っている。application を作り直した場合は AUD Tag も変わる |
| 「サーバーに接続しています」から変わらない | Worker 単位の Access が有効になっている可能性がある。Worker の **Access** タブで無効にし、手順4のホスト名単位の設定だけを使用する |
| 通話中に「中継サーバーを使用できません」と表示される | Worker のログの `turn_unavailable` を確認する。`status` が 401 または 403 の場合は、`TURN_KEY_ID` と `TURN_KEY_API_TOKEN` の組み合わせが誤っている |
| ビルドが Worker 名の不一致で失敗する | ダッシュボードの Worker 名を `oya-sapo` にする |

ログは、Worker の **Observability** で確認できます。トークン、ペアリングコード、SDP、ICE candidate は記録されません。

## 参照した資料

- [TURN の認証情報](https://developers.cloudflare.com/realtime/turn/generate-credentials/)
- [Workers Builds](https://developers.cloudflare.com/workers/ci-cd/builds/)、[設定項目](https://developers.cloudflare.com/workers/ci-cd/builds/configuration/)、[依存ライブラリの自動インストールの省略](https://developers.cloudflare.com/workers/ci-cd/builds/build-image/)
- [Zero Trust の開始](https://developers.cloudflare.com/cloudflare-one/setup/)、[Cloudflare でのログイン](https://developers.cloudflare.com/cloudflare-one/integrations/identity-providers/cloudflare/)、[One-time PIN](https://developers.cloudflare.com/cloudflare-one/integrations/identity-providers/one-time-pin/)
- [self-hosted application と Public path override](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/self-hosted-public-app/)
- [Worker での Access と WebSocket の制限](https://developers.cloudflare.com/workers/configuration/cloudflare-access/)
- [セッションの有効期間](https://developers.cloudflare.com/cloudflare-one/access-controls/access-settings/session-management/)
- [Worker の secret](https://developers.cloudflare.com/workers/configuration/secrets/)
