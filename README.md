# oya-sapo

離れて暮らす親の Android 端末を、子がブラウザから音声で案内しながらサポートするためのアプリです。

- 設計: [docs/design.md](docs/design.md)
- 作業の再開: [docs/handoff.md](docs/handoff.md)
- Cloudflare の設定手順: [docs/setup.md](docs/setup.md)
- プロトコル: [protocol/README.md](protocol/README.md)

## 構成

| ディレクトリ | 内容 |
|---|---|
| `protocol/` | メッセージの定義と、Kotlin・TypeScript 共通のテストデータ |
| `worker/` | Cloudflare Worker と Durable Object |
| `web/` | 子が使用する閲覧ページ |
| `app/` | Android アプリ(未着手) |

## 開発

Node.js 22.19 以降を使用します。

```bash
npm ci
npm run dev         # http://localhost:8787 で起動する(認証と TURN は省略される)
npm run typecheck
npm test            # 単体テスト
npm run test:e2e    # Playwright によるブラウザのテスト
```

`npm run dev` では、親役のテストページを `http://localhost:8787/test-page/parent` で開けます。閲覧ページとは別のブラウザプロファイルで開いてください。

Playwright のブラウザがない環境では、先に `npx playwright install chromium` を実行してください。

### 認証の省略

認証を省略する処理は `worker/dev/index.ts` だけにあり、`wrangler.dev.jsonc` を指定した場合にだけ使用されます。本番の entry point(`worker/src/index.ts`)からは参照されず、環境変数で有効にすることもできません。本番の成果物に含まれないことは `worker/test-build/production-bundle.test.ts` で確認しています。

### TURN 経由の強制

閲覧ページを `?relay=1` 付きで開くと、直接通信を使用せず、TURN 経由だけで接続します。設計書の「実機で確認する項目」の2番で使用します。
