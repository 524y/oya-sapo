/**
 * ローカル開発と E2E テスト専用の entry point。
 *
 * 認証を省略する処理はこのファイルだけに置く。本番の entry point(src/index.ts)は
 * このファイルを参照しないため、環境変数などの設定で本番の認証が省略されることはない。
 * test-build/production-bundle.test.ts で、本番の成果物に含まれないことを確認する。
 */
import type { IceServer } from "@oya-sapo/protocol";
import { createFetchHandler } from "../src/app.ts";
import type { Env } from "../src/env.ts";
import { FamilyHub as ProductionFamilyHub } from "../src/family-hub.ts";

const DEV_AUTH_MARKER = "oya-sapo-dev-auth";
/** 10.0.2.2 は、Android エミュレーターからホストの 127.0.0.1 に接続するためのアドレス。 */
const LOCAL_HOSTS = ["localhost", "127.0.0.1", "10.0.2.2"];

export class FamilyHub extends ProductionFamilyHub {
  /** ローカルでは直接通信するため、TURN の認証情報を取得しない。 */
  protected override async createIceServers(): Promise<IceServer[]> {
    return [];
  }
}

const handle = createFetchHandler(async () => ({ ok: true, viewer: { email: "taro@example.com" } }));

export default {
  async fetch(request, env) {
    if (!LOCAL_HOSTS.includes(new URL(request.url).hostname)) {
      return new Response("ローカル開発専用です", { status: 403 });
    }
    // ブラウザの WebSocket は Authorization ヘッダーを送信できない。親役のテストページは
    // 端末トークンをサブプロトコルで渡し、ここでヘッダーに変換する。
    const [marker, token] = (request.headers.get("Sec-WebSocket-Protocol") ?? "").split(/,\s*/);
    if (marker !== DEV_AUTH_MARKER || !token) return handle(request, env);
    const headers = new Headers(request.headers);
    headers.delete("Sec-WebSocket-Protocol");
    headers.set("Authorization", `Bearer ${token}`);
    const response = await handle(new Request(request, { headers }), env);
    if (!response.webSocket) return response;
    return new Response(null, {
      status: 101,
      webSocket: response.webSocket,
      headers: { "Sec-WebSocket-Protocol": DEV_AUTH_MARKER },
    });
  },
} satisfies ExportedHandler<Env>;
