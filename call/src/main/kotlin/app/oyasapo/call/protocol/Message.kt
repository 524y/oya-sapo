package app.oyasapo.call.protocol

/*
 * 親アプリ、閲覧ページ、サーバーが交換するメッセージ。
 * 定義は protocol/src/index.ts を正とし、共通のテストデータ(protocol/testdata/messages.json)で一致を確認する。
 */

const val PROTOCOL_VERSION = 1

/** 受信を許可する1メッセージの最大文字数。 */
const val MAX_MESSAGE_LENGTH = 64 * 1024
const val MAX_NAME_LENGTH = 40

/** 死活確認。JSON ではなく固定の文字列を使用する。 */
const val PING = "ping"
const val PONG = "pong"

/** 同じ端末の新しい接続に置き換えられた場合の、WebSocket の終了コード。 */
const val CLOSE_REPLACED = 4001

/** 端末の登録が解除された場合の、WebSocket の終了コード。 */
const val CLOSE_REVOKED = 4403

/** メッセージの作成元。DEVICE は親アプリ、VIEWER は子の閲覧ページ。 */
enum class Author { DEVICE, VIEWER, SERVER }

// 以下の列挙型は、名前を小文字にした文字列を JSON の値として使用する。

enum class EndReason {
    ENDED_BY_DEVICE,
    ENDED_BY_VIEWER,
    CONNECT_TIMEOUT,
    CONNECTION_LOST,
    CONFIRM_TIMEOUT,
    MAX_DURATION,
    DEVICE_REVOKED,
    DEVICE_RESTARTED,
    VIEWER_RESTARTED,
    NOT_FOUND,
}

enum class IceState { CONNECTED, DISCONNECTED }

enum class ScreenSharing { OFF, SHARING }

enum class ScreenReason { NOT_STARTED, REQUESTING, DENIED, STOPPED_BY_DEVICE, SCREEN_LOCKED, STOPPED_BY_SYSTEM }

enum class ErrorCode { BAD_MESSAGE, UNSUPPORTED_VERSION, BUSY, VIEWER_UNAVAILABLE, NOT_IN_CALL, TURN_UNAVAILABLE }

/** 親の端末で不足している設定。 */
enum class MissingItem { MICROPHONE, NOTIFICATIONS, OVERLAY, UNUSED_APP_RESTRICTIONS }

/** 認証情報をログに出力しないように、toString には URL だけを含める。 */
data class IceServer(val urls: List<String>, val username: String? = null, val credential: String? = null) {
    override fun toString() = "IceServer(urls=$urls)"
}

data class IceCandidate(val candidate: String, val sdpMid: String?, val sdpMLineIndex: Int?) {
    override fun toString() = "IceCandidate"
}

sealed interface Message

/** 特定の通話に属するメッセージ */
sealed interface CallMessage : Message {
    val callId: String
}

data class ViewerStandby(val active: Boolean, val displayName: String? = null) : Message

/**
 * @property displayName 待機中の子、または最後に待機した子の表示名。一度も待機していない場合は null。
 * @property busy 別の端末がサポート中の場合は true。
 */
data class ViewerPresence(val standby: Boolean, val displayName: String?, val busy: Boolean) : Message

data class DeviceStatus(val missing: List<MissingItem>) : Message

data object CallStart : Message

data class CallStarted(override val callId: String, val iceServers: List<IceServer>, val peerName: String) : CallMessage

data class CallState(override val callId: String, val state: IceState) : CallMessage

data class CallConfirm(override val callId: String, val timeoutSeconds: Int) : CallMessage

data class CallContinue(override val callId: String) : CallMessage

data class CallEnd(override val callId: String) : CallMessage

data class CallEnded(override val callId: String, val reason: EndReason) : CallMessage

data class CallResume(override val callId: String) : CallMessage

data class RtcOffer(override val callId: String, val sdp: String) : CallMessage {
    override fun toString() = "RtcOffer(callId=$callId)"
}

data class RtcAnswer(override val callId: String, val sdp: String) : CallMessage {
    override fun toString() = "RtcAnswer(callId=$callId)"
}

/** candidate が null の場合は、candidate の収集が完了したことを示す。 */
data class RtcIce(override val callId: String, val candidate: IceCandidate?) : CallMessage

data class ScreenRequest(override val callId: String) : CallMessage

data class ScreenState(override val callId: String, val state: ScreenSharing, val reason: ScreenReason?) : CallMessage

/**
 * @property micSilenced OS がマイク入力を無音にしている。
 * @property inPhoneCall 通常の電話の通話中。
 * @property volume 親の端末の通話音量(%)。親だけが送信する。
 */
data class AudioState(
    override val callId: String,
    val muted: Boolean,
    val micSilenced: Boolean,
    val inPhoneCall: Boolean,
    val volume: Int? = null,
) : CallMessage

data class AudioVolume(override val callId: String, val volume: Int) : CallMessage

data class ErrorMessage(val code: ErrorCode, val callId: String? = null) : Message
