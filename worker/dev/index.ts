/**
 * ローカル開発と E2E テスト専用の entry point。
 *
 * 認証を省略する処理はこのファイルだけに置く。本番の entry point(src/index.ts)は
 * このファイルを参照しないため、環境変数などの設定で本番の認証が省略されることはない。
 * test-build/production-bundle.test.ts で、本番の成果物に含まれないことを確認する。
 */
import type { IceServer } from "@oya-sapo/protocol";
import { createFetchHandler } from "../src/app.ts";
import { CallRoom as ProductionCallRoom } from "../src/call-room.ts";
import type { Env } from "../src/env.ts";

export { Registry } from "../src/registry.ts";

const DEV_AUTH_MARKER = "oya-sapo-dev-auth";
/** 10.0.2.2 は、Android エミュレーターからホストの 127.0.0.1 に接続するためのアドレス。 */
const LOCAL_HOSTS = ["localhost", "127.0.0.1", "10.0.2.2"];

export class CallRoom extends ProductionCallRoom {
  /** ローカルでは直接通信するため、TURN の認証情報を取得しない。 */
  protected override async createIceServers(): Promise<IceServer[]> {
    return [];
  }
}

/** 別の子として操作する場合は、この名前の Cookie にメールアドレスを設定する。 */
const VIEWER_COOKIE = "oya-sapo-dev-viewer";
const LOGIN_DURATION = 24 * 60 * 60_000;

const handle = createFetchHandler(async (request) => {
  const cookies = (request.headers.get("Cookie") ?? "").split(/;\s*/);
  const email = cookies.find((cookie) => cookie.startsWith(`${VIEWER_COOKIE}=`))?.slice(VIEWER_COOKIE.length + 1);
  return { ok: true, viewer: { email: email || "taro@example.com", expiresAt: Date.now() + LOGIN_DURATION } };
});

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
