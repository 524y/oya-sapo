import {
  array,
  bool,
  int,
  nullable,
  object,
  oneOf,
  optional,
  SchemaError,
  text,
  type Check,
  type InferShape,
} from "./schema.ts";

export const PROTOCOL_VERSION = 1;

/** 受信を許可する1メッセージの最大文字数。 */
export const MAX_MESSAGE_LENGTH = 64 * 1024;

/** 死活確認。Durable Object を休止から復帰させないため、JSON ではなく固定の文字列を使用する。 */
export const PING = "ping";
export const PONG = "pong";

/**
 * 同じ端末または同じ子の、新しい接続に置き換えた場合の WebSocket の終了コード。
 * 受信した側は再接続しない。
 */
export const CLOSE_REPLACED = 4001;
/**
 * 端末の登録を解除した場合の終了コード。受信した側は再接続しない。
 * 端末を使用できなくなった子と、使用できる子がいなくなった端末に送信する。
 */
export const CLOSE_REVOKED = 4403;
/**
 * 子のログインの有効期限が切れた場合の終了コード。閲覧ページだけに送信する。
 * 受信した側は再接続し、もう一度ログインを確認する。
 */
export const CLOSE_EXPIRED = 4401;

/** メッセージの作成元。device は親アプリ、viewer は子の閲覧ページ。 */
export type Author = "device" | "viewer" | "server";

export const END_REASONS = [
  "ended_by_device",
  "ended_by_viewer",
  "connect_timeout",
  "connection_lost",
  "confirm_timeout",
  "max_duration",
  "device_revoked",
  "device_restarted",
  "viewer_restarted",
  "not_found",
] as const;
export type EndReason = (typeof END_REASONS)[number];

/**
 * 通話が終了しても子の待機を継続する理由。
 * 親がアプリを開き直した場合に、子の操作を待たずに再接続するためである。
 */
export function keepsStandby(reason: EndReason): boolean {
  return reason === "device_restarted";
}

export const SCREEN_REASONS = [
  "not_started",
  "requesting",
  "denied",
  "stopped_by_device",
  "screen_locked",
  "stopped_by_system",
] as const;
export type ScreenReason = (typeof SCREEN_REASONS)[number];

/** 親の端末で不足している設定。重要な順に並べる。 */
export const MISSING_ITEMS = [
  "microphone",
  "notifications",
  "overlay",
  /** Android の「使用していないアプリ」の制限が有効で、権限が自動で取り消される可能性がある。 */
  "unused_app_restrictions",
] as const;
export type MissingItem = (typeof MISSING_ITEMS)[number];

export const ERROR_CODES = [
  "bad_message",
  "unsupported_version",
  "busy",
  "viewer_unavailable",
  "not_in_call",
  "turn_unavailable",
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export const MAX_NAME_LENGTH = 40;
const name = text(1, MAX_NAME_LENGTH);
const sdp = text(1, 48 * 1024);
const volume = int(0, 100);
const callId = text(1, 64);

const iceServer = object({
  urls: array(text(1, 256), 16),
  username: optional(text(1, 512)),
  credential: optional(text(1, 512)),
});
export type IceServer = ReturnType<typeof iceServer>;

const iceCandidate = object({
  candidate: text(0, 2048),
  sdpMid: nullable(text(0, 64)),
  sdpMLineIndex: nullable(int(0, 255)),
});

type CallIdRule = "required" | "optional" | "none";
interface Definition {
  authors: readonly Author[];
  callId: CallIdRule;
  body: Record<string, Check<unknown>>;
}

const define = <
  const A extends readonly Author[],
  const C extends CallIdRule,
  B extends Record<string, Check<unknown>>,
>(authors: A, callIdRule: C, body: B) => ({ authors, callId: callIdRule, body });

const definitions = {
  "viewer.standby": define(["viewer"], "none", { active: bool, displayName: optional(name) }),
  "viewer.presence": define(["server"], "none", {
    standby: bool,
    /** 待機中の子、または最後に待機した子の表示名。一度も待機していない場合は null。 */
    displayName: nullable(name),
    /** 常に false。端末ごとに独立して通話できるため使用しないが、以前の版の親アプリが必須とするため残す。 */
    busy: bool,
  }),
  /**
   * 親の端末で不足している設定の報告。空の配列は不足がないことを示す。
   * サーバーは端末ごとに保存し、通話中の子に転送する。
   */
  "device.status": define(["device"], "none", {
    missing: array(oneOf(MISSING_ITEMS), MISSING_ITEMS.length),
  }),
  "call.start": define(["device"], "none", {}),
  "call.started": define(["server"], "required", { iceServers: array(iceServer, 8), peerName: name }),
  /** ICE の接続状態の報告。サーバーが通話の状態遷移と時間制限を管理するために使用する。 */
  "call.state": define(["device", "viewer"], "required", {
    state: oneOf(["connected", "disconnected"]),
  }),
  "call.confirm": define(["server"], "required", { timeoutSeconds: int(0, 3600) }),
  "call.continue": define(["viewer"], "required", {}),
  "call.end": define(["device", "viewer"], "required", {}),
  "call.ended": define(["server"], "required", { reason: oneOf(END_REASONS) }),
  "call.resume": define(["device", "viewer"], "required", {}),
  "rtc.offer": define(["device"], "required", { sdp }),
  "rtc.answer": define(["viewer"], "required", { sdp }),
  /** candidate が null の場合は、candidate の収集が完了したことを示す。 */
  "rtc.ice": define(["device", "viewer"], "required", { candidate: nullable(iceCandidate) }),
  "screen.request": define(["viewer"], "required", {}),
  "screen.state": define(["device"], "required", {
    state: oneOf(["off", "sharing"]),
    reason: nullable(oneOf(SCREEN_REASONS)),
  }),
  "audio.state": define(["device", "viewer"], "required", {
    muted: bool,
    /** OS がマイク入力を無音にしている。 */
    micSilenced: bool,
    /** 通常の電話の通話中。 */
    inPhoneCall: bool,
    /** 親の端末の通話音量(%)。親だけが送信する。 */
    volume: optional(volume),
  }),
  "audio.volume": define(["viewer"], "required", { volume }),
  error: define(["server"], "optional", { code: oneOf(ERROR_CODES) }),
};
// 定義の形式を型で検査する。
definitions satisfies Record<string, Definition>;

type Definitions = typeof definitions;
export type MessageType = keyof Definitions;
export const MESSAGE_TYPES = Object.keys(definitions) as MessageType[];

type CallIdField<R extends CallIdRule> = R extends "required"
  ? { callId: string }
  : R extends "optional"
    ? { callId?: string }
    : unknown;

type Flatten<T> = { [K in keyof T]: T[K] };

/** 共通項目 v を除いたメッセージ。送信時に encodeMessage が v を付ける。 */
export type MessageOf<T extends MessageType> = T extends MessageType
  ? Flatten<{ type: T } & CallIdField<Definitions[T]["callId"]> & InferShape<Definitions[T]["body"]>>
  : never;
export type Message = MessageOf<MessageType>;

type TypesBy<A extends Author> = {
  [T in MessageType]: A extends Definitions[T]["authors"][number] ? T : never;
}[MessageType];
export type MessageFrom<A extends Author> = MessageOf<TypesBy<A>>;

export type ParseResult<M> =
  | { ok: true; message: M }
  | { ok: false; code: "bad_message" | "unsupported_version"; detail: string };

/**
 * 受信した文字列を検証する。authors には、受け入れる作成元を指定する。
 * 未定義の項目は結果に含めない。
 */
export function parseMessage<A extends Author>(
  raw: string,
  authors: readonly A[],
): ParseResult<MessageFrom<A>> {
  const bad = (detail: string) => ({ ok: false, code: "bad_message", detail }) as const;
  if (raw.length > MAX_MESSAGE_LENGTH) return bad("メッセージが長すぎます");
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return bad("JSON ではありません");
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return bad("オブジェクトが必要です");
  }
  const source = value as Record<string, unknown>;
  if (source.v !== PROTOCOL_VERSION) {
    return { ok: false, code: "unsupported_version", detail: "v に対応していません" };
  }
  if (typeof source.type !== "string" || !Object.hasOwn(definitions, source.type)) {
    return bad("type が未定義です");
  }
  const type = source.type as MessageType;
  const definition: Definition = definitions[type];
  if (!definition.authors.some((author) => (authors as readonly Author[]).includes(author))) {
    return bad(`${type}: この送信元からは受信できません`);
  }
  try {
    const header =
      definition.callId === "none"
        ? {}
        : object({ callId: definition.callId === "required" ? callId : optional(callId) })(source, type);
    const body = object(definition.body)(source, type);
    return { ok: true, message: { type, ...header, ...body } as unknown as MessageFrom<A> };
  } catch (error) {
    if (error instanceof SchemaError) return bad(error.message);
    throw error;
  }
}

export function encodeMessage(message: Message): string {
  return JSON.stringify({ v: PROTOCOL_VERSION, ...message });
}
