package app.oyasapo.call

import app.oyasapo.call.protocol.AudioState
import app.oyasapo.call.protocol.AudioVolume
import app.oyasapo.call.protocol.CallEnd
import app.oyasapo.call.protocol.CallEnded
import app.oyasapo.call.protocol.CallResume
import app.oyasapo.call.protocol.CallStart
import app.oyasapo.call.protocol.CallStarted
import app.oyasapo.call.protocol.CallState
import app.oyasapo.call.protocol.DeviceStatus
import app.oyasapo.call.protocol.EndReason
import app.oyasapo.call.protocol.ErrorCode
import app.oyasapo.call.protocol.ErrorMessage
import app.oyasapo.call.protocol.IceState
import app.oyasapo.call.protocol.Message
import app.oyasapo.call.protocol.MissingItem
import app.oyasapo.call.protocol.RtcAnswer
import app.oyasapo.call.protocol.RtcIce
import app.oyasapo.call.protocol.ScreenReason
import app.oyasapo.call.protocol.ScreenRequest
import app.oyasapo.call.protocol.ScreenSharing
import app.oyasapo.call.protocol.ScreenState
import app.oyasapo.call.protocol.ViewerPresence
import okhttp3.WebSocket
import okhttp3.WebSocketListener

/** 自動で再接続しない理由 */
enum class StopReason {
    /** 同じ端末の新しい接続に置き換えられた。 */
    REPLACED,

    /** 端末の登録が解除された。 */
    REVOKED,
}

/** 画面に表示する状態 */
sealed interface SessionState {
    /** アプリを開いていないため、接続していない。 */
    data object Closed : SessionState

    /** サーバーに接続している。 */
    data object Connecting : SessionState

    /** サーバーに接続できない。自動で再接続する。 */
    data object Offline : SessionState

    /**
     * 子の待機を待っている。
     *
     * @property viewerName 最後に待機した子の表示名。一度も待機していない場合は null。
     * @property busy 別の端末がサポート中の場合は true。
     */
    data class Waiting(val viewerName: String?, val busy: Boolean) : SessionState

    /** 子が待機中のため、通話を開始している。 */
    data class Starting(val viewerName: String?) : SessionState

    /**
     * @property connected 最初の接続の途中は null、再接続中は false。
     * @property screenOffReason 画面を共有していない理由。共有中は null。
     */
    data class InCall(
        val peerName: String,
        val connected: Boolean?,
        val screenOffReason: ScreenReason?,
    ) : SessionState

    /** 親が通話を終了し、サーバーの応答を待っている。 */
    data object Ending : SessionState

    /** 親が通話を終了した後も、待機中の子がいる。アプリを開き直すか、待機が一度解除されるまで発信しない。 */
    data object Ended : SessionState

    data class Stopped(val reason: StopReason) : SessionState

    /** 通話の開始から終了までの間は true。フォアグラウンドサービスを実行する条件とする。 */
    val isCallActive: Boolean get() = this is Starting || this is InCall
}

/**
 * アプリを開いてから通話が終了するまでの状態を管理する。
 *
 * 親がアプリを開いている間だけサーバーに接続し、通話中はアプリが背面に移動しても接続を維持する。
 * すべて EventLoop のスレッドで呼び出す。
 *
 * @param openWebSocket サーバーへの WebSocket の接続を開始する。[Server.openWebSocket] を参照。
 */
class CallSession(
    private val loop: EventLoop,
    private val openWebSocket: (WebSocketListener) -> WebSocket,
    private val rtcFactory: RtcConnection.Factory,
    private val audio: CallAudio,
    private val screenCapture: ScreenCapture,
    private val log: (String) -> Unit,
    private val onStateChange: (SessionState) -> Unit,
) {
    var state: SessionState = SessionState.Closed
        private set

    private var visible = false
    private var missing: List<MissingItem> = emptyList()

    private var signaling: Signaling? = null
    private var online = false
    private var connectFailed = false
    private var stopped: StopReason? = null

    /** 現在の接続で最後に受信した待機の状態 */
    private var presence: ViewerPresence? = null
    private var viewerName: String? = null

    /** 通話を開始している間は true。call.start を送信する前と、WebSocket の再接続中も含む。 */
    private var starting = false

    /** 現在の接続で call.start を送信し、応答を待っている。 */
    private var startRequested = false
    private var startTimer: Timer? = null

    private var call: ActiveCall? = null

    /** 親が終了を要求した。call は、サーバーに終了を伝えるまで維持する。 */
    private var ending = false
    private var endSent = false
    private var endTimer: Timer? = null

    /**
     * 親が通話を終了したため、発信を保留している。終了と同時に子がページを開き直した場合や、
     * 別の子が待機中の場合に、親の意図に反して再び発信することを防ぐ。
     */
    private var held = false

    /** アプリの画面が表示されたとき、または非表示になったときに呼び出す。 */
    fun setVisible(visible: Boolean) {
        if (visible && !this.visible) held = false
        this.visible = visible
        when {
            !visible -> disconnectIfUnused()
            signaling == null -> connect()
            else -> signaling?.retryNow()
        }
        publish()
    }

    /** 不足している設定を子に通知する。マイクの許可がない間は、通話を開始しない。 */
    fun setMissing(items: Set<MissingItem>) {
        val next = items.sorted()
        if (next == missing) return
        missing = next
        signaling?.send(DeviceStatus(missing))
        requestCall()
        publish()
    }

    /** 端末がネットワークに接続したときに呼び出す。 */
    fun onNetworkAvailable() {
        signaling?.retryNow()
    }

    /**
     * 端末の回線が、Wi-Fi とモバイル回線の間などで切り替わったときに呼び出す。
     * offer と candidate は、WebSocket の再接続が完了した後に送信する。
     */
    fun onNetworkChange() {
        signaling?.reconnect()
        if (!ending) call?.restartIce()
    }

    /** 親が「終了」を押したときに呼び出す。サーバーの応答を待たずに音声を停止する。 */
    fun end() {
        val call = call ?: return
        if (ending) return
        ending = true
        held = true
        call.close()
        audio.stop()
        endTimer = loop.schedule(END_TIMEOUT) {
            endSent = true
            disconnectIfUnused()
            publish()
        }
        sendEnd(call)
        publish()
    }

    /** 通話中の場合は終了し、接続を終了する。端末を登録し直したときに呼び出す。 */
    fun close() {
        visible = false
        call?.let { send(CallEnd(it.id)) }
        disconnect()
        publish()
    }

    private fun connect() {
        stopped = null
        connectFailed = false
        signaling = Signaling(loop, openWebSocket, object : Signaling.Listener {
            override fun onOpen() = handleOpen()
            override fun onMessage(message: Message) {
                handleMessage(message)
                publish()
            }

            override fun onDown(opened: Boolean) {
                online = false
                connectFailed = !opened
                publish()
            }

            override fun onStopped(reason: StopReason) {
                signaling = null
                reset()
                stopped = reason
                publish()
            }
        }, log)
    }

    private fun disconnect() {
        signaling?.close()
        signaling = null
        reset()
    }

    private fun reset() {
        online = false
        presence = null
        finishStarting()
        closeCall()
    }

    /** 親がアプリを開いておらず、通話もしていない場合は接続を終了する。 */
    private fun disconnectIfUnused() {
        val hasCall = call != null && !(ending && endSent)
        if (!visible && !starting && !hasCall) disconnect()
    }

    private fun handleOpen() {
        online = true
        presence = null
        startRequested = false
        send(DeviceStatus(missing))
        call?.let { call ->
            send(CallResume(call.id))
            if (ending) {
                sendEnd(call)
            } else {
                sendStates(call)
                call.resend()
            }
        }
        publish()
    }

    private fun handleMessage(message: Message) {
        when (message) {
            is ViewerPresence -> {
                presence = message
                viewerName = message.displayName
                if (!message.standby) held = false
                requestCall()
            }
            is CallStarted -> startCall(message)
            is CallEnded -> if (startRequested || message.callId == call?.id) handleEnded(message.reason)
            is RtcAnswer -> currentCall(message.callId)?.acceptAnswer(message.sdp)
            is RtcIce -> message.candidate?.let { currentCall(message.callId)?.acceptCandidate(it) }
            is AudioVolume -> currentCall(message.callId)?.let {
                audio.setVolume(message.volume)
                sendAudioState(it)
            }
            is ScreenRequest -> currentCall(message.callId)?.requestScreen()
            is ErrorMessage -> handleError(message.code)
            else -> {}
        }
    }

    private fun currentCall(callId: String) = call?.takeIf { it.id == callId && !ending }

    /** 子が待機中の場合に、通話の開始を要求する。 */
    private fun requestCall() {
        val presence = presence ?: return
        if (!online || call != null || startRequested) return
        if (presence.standby && !presence.busy && !held && MissingItem.MICROPHONE !in missing) {
            beginStarting()
            startRequested = true
            send(CallStart)
        } else {
            finishStarting()
            disconnectIfUnused()
        }
    }

    private fun beginStarting() {
        starting = true
        startRequested = false
        if (startTimer != null) return
        startTimer = loop.schedule(START_TIMEOUT) {
            finishStarting()
            if (visible) requestCall() else disconnectIfUnused()
            publish()
        }
    }

    private fun finishStarting() {
        starting = false
        startRequested = false
        startTimer?.cancel()
        startTimer = null
    }

    private fun handleError(code: ErrorCode) {
        if (!startRequested || (code != ErrorCode.BUSY && code != ErrorCode.VIEWER_UNAVAILABLE)) return
        // 状況が変わると viewer.presence が届くため、それまで待つ。
        presence = presence?.copy(standby = false, busy = code == ErrorCode.BUSY)
        finishStarting()
        disconnectIfUnused()
    }

    private fun startCall(message: CallStarted) {
        if (!startRequested) {
            // 開始を取りやめた後に成立した通話
            send(CallEnd(message.callId))
            return
        }
        finishStarting()
        val call = ActiveCall(
            message, rtcFactory, screenCapture, loop, ::send, ::handleIceStateChange, ::handleScreenChange,
            ::handleTimeout,
        )
        this.call = call
        audio.start { this.call?.takeUnless { ending }?.let(::sendAudioState) }
        sendStates(call)
        call.start()
    }

    private fun handleIceStateChange() {
        call?.let(::sendIceState)
        publish()
    }

    private fun handleScreenChange() {
        call?.let(::sendScreenState)
        publish()
    }

    /** サーバーの応答を待たずに終了する。サーバーも、同じ制限時間で通話を終了し、待機の状態を通知する。 */
    private fun handleTimeout(reason: EndReason) {
        handleEnded(reason)
        publish()
    }

    private fun handleEnded(reason: EndReason) {
        log("通話が終了しました: ${reason.name.lowercase()}")
        closeCall()
        if (online && !held && reason in VIEWER_MAY_RETURN) {
            // アプリが背面にある場合も、続けて届く viewer.presence を待ち、子が待機中であれば接続し直す。
            beginStarting()
        } else {
            finishStarting()
            disconnectIfUnused()
        }
    }

    private fun closeCall() {
        val call = call ?: return
        endTimer?.cancel()
        this.call = null
        if (!ending) {
            call.close()
            audio.stop()
        }
        ending = false
        endSent = false
    }

    /** WebSocket が切断されている場合は、再接続後に送信する。 */
    private fun sendEnd(call: ActiveCall) {
        if (!send(CallEnd(call.id))) return
        endSent = true
        disconnectIfUnused()
    }

    private fun sendStates(call: ActiveCall) {
        sendIceState(call)
        sendScreenState(call)
        sendAudioState(call)
    }

    private fun sendIceState(call: ActiveCall) {
        call.iceState?.let { send(CallState(call.id, it)) }
    }

    private fun sendScreenState(call: ActiveCall) {
        val reason = call.screenOffReason
        send(ScreenState(call.id, if (reason == null) ScreenSharing.SHARING else ScreenSharing.OFF, reason))
    }

    private fun sendAudioState(call: ActiveCall) {
        send(
            AudioState(
                call.id, muted = false, micSilenced = audio.micSilenced, inPhoneCall = audio.inPhoneCall,
                volume = audio.volume,
            ),
        )
    }

    private fun send(message: Message): Boolean = signaling?.send(message) ?: false

    private fun publish() {
        val next = currentState()
        if (next == state) return
        state = next
        onStateChange(next)
    }

    private fun currentState(): SessionState {
        stopped?.let { return SessionState.Stopped(it) }
        if (ending) return SessionState.Ending
        call?.let { call ->
            return SessionState.InCall(
                call.peerName, call.iceState?.let { it == IceState.CONNECTED }, call.screenOffReason,
            )
        }
        if (starting) return SessionState.Starting(viewerName)
        if (signaling == null) return SessionState.Closed
        if (!online) return if (connectFailed) SessionState.Offline else SessionState.Connecting
        val presence = presence ?: return SessionState.Connecting
        if (held && presence.standby && !presence.busy) return SessionState.Ended
        return SessionState.Waiting(presence.displayName, presence.busy)
    }

    private companion object {
        /** 通話の開始を要求してから、応答を待つ時間 */
        const val START_TIMEOUT = 30_000L

        /** WebSocket の切断中に終了した場合に、終了の送信を試みる時間 */
        const val END_TIMEOUT = 10_000L

        /**
         * 子がページを開き直して待機している可能性がある、通話の終了の理由。子の古い接続が切断されたことを
         * サーバーが検知できない場合は、開き直しても、時間制限で終了するまで前の通話が続く。
         */
        val VIEWER_MAY_RETURN =
            setOf(EndReason.VIEWER_RESTARTED, EndReason.CONNECTION_LOST, EndReason.CONNECT_TIMEOUT)
    }
}
