package app.oyasapo.call

import app.oyasapo.call.protocol.CallMessage
import app.oyasapo.call.protocol.CallStarted
import app.oyasapo.call.protocol.EndReason
import app.oyasapo.call.protocol.IceCandidate
import app.oyasapo.call.protocol.IceState
import app.oyasapo.call.protocol.RtcIce
import app.oyasapo.call.protocol.RtcOffer
import app.oyasapo.call.protocol.ScreenReason

/**
 * 1回の通話の WebRTC 接続、SDP と candidate の交換、画面共有、接続の時間制限を管理する。
 *
 * @param send WebSocket が切断されている場合は false を返す。
 * @param onTimeout 制限時間内に子と接続できない場合に呼び出す。
 */
internal class ActiveCall(
    started: CallStarted,
    rtcFactory: RtcConnection.Factory,
    screenCapture: ScreenCapture,
    private val loop: EventLoop,
    private val send: (CallMessage) -> Boolean,
    private val onIceStateChange: () -> Unit,
    private val onScreenChange: () -> Unit,
    private val onTimeout: (EndReason) -> Unit,
) {
    val id = started.callId
    val peerName = started.peerName

    /** 最後に確定した ICE の状態。最初の接続が完了するまでは null。 */
    var iceState: IceState? = null
        private set

    private enum class Negotiation { STABLE, CREATING_OFFER, WAITING_ANSWER }

    private var negotiation = Negotiation.STABLE
    private var closed = false
    private var offerTimer: Timer? = null

    /** offer の交換中に、回線が切り替わったか、接続に失敗した。answer を適用した後に、もう一度 ICE restart を行う。 */
    private var restartPending = false

    /** 適用済みの answer の ice-ufrag */
    private var remoteUfrag: String? = null

    /**
     * サーバーも同じ時間制限で通話を終了するが、端末の回線が切断されている間は、終了の通知を受信できない。
     * マイクと画面の取得を続けないように、端末でも時間を計測する。
     */
    private var connectionTimer: Timer? = null

    /** answer を適用する前に受信した candidate */
    private val remoteCandidates = mutableListOf<IceCandidate>()

    /** WebSocket の切断中に収集した candidate */
    private val unsentCandidates = mutableListOf<IceCandidate?>()

    private val rtc = rtcFactory.create(started.iceServers, object : RtcConnection.Listener {
        override fun onOfferReady() = onLoop {
            negotiation = Negotiation.WAITING_ANSWER
            sendOffer()
        }

        override fun onCandidate(candidate: IceCandidate?) = onLoop {
            if (!send(RtcIce(id, candidate))) unsentCandidates += candidate
        }

        override fun onStateChange(state: RtcConnection.State) = onLoop { handleState(state) }

        private fun onLoop(action: () -> Unit) = loop.post { if (!closed) action() }
    })

    private val screen = ScreenShare(screenCapture) {
        rtc.setScreenEnabled(screenOffReason == null)
        onScreenChange()
    }

    /** 画面を共有していない理由。共有中は null。 */
    val screenOffReason: ScreenReason? get() = screen.offReason

    fun start() {
        startConnectionTimer(CONNECT_TIMEOUT, EndReason.CONNECT_TIMEOUT)
        createOffer(iceRestart = false)
    }

    /** 新しい candidate で接続し直す。端末の回線が切り替わったときは、ICE の切断を待たずに呼び出す。 */
    fun restartIce() {
        // answer には対応する offer を特定する情報がないため、同時に交換する offer は1件に限定する。
        if (negotiation == Negotiation.STABLE) createOffer(iceRestart = true) else restartPending = true
    }

    /** 子が画面共有の再開を依頼したときに呼び出す。 */
    fun requestScreen() = screen.request()

    fun acceptAnswer(sdp: String) {
        // offer を再送した場合は、2件目の answer が届く。
        if (negotiation != Negotiation.WAITING_ANSWER) return
        // ICE restart に対する answer では、必ず ice-ufrag が変わる。同じ場合は、前の offer に対する2件目の answer である。
        val ufrag = ICE_UFRAG.find(sdp)?.value
        if (ufrag != null && ufrag == remoteUfrag) return
        remoteUfrag = ufrag
        negotiation = Negotiation.STABLE
        offerTimer?.cancel()
        rtc.setAnswer(sdp)
        remoteCandidates.forEach(rtc::addCandidate)
        remoteCandidates.clear()
        if (restartPending) {
            restartPending = false
            createOffer(iceRestart = true)
        }
    }

    fun acceptCandidate(candidate: IceCandidate) {
        if (negotiation == Negotiation.STABLE) rtc.addCandidate(candidate) else remoteCandidates += candidate
    }

    /** WebSocket の切断中に送信できなかった内容を送信する。call.resume の後に呼び出す。 */
    fun resend() {
        if (negotiation == Negotiation.WAITING_ANSWER) sendOffer()
        val candidates = unsentCandidates.toList()
        unsentCandidates.clear()
        for (candidate in candidates) send(RtcIce(id, candidate))
    }

    fun close() {
        if (closed) return
        closed = true
        offerTimer?.cancel()
        connectionTimer?.cancel()
        screen.close()
        rtc.close()
    }

    private fun createOffer(iceRestart: Boolean) {
        negotiation = Negotiation.CREATING_OFFER
        rtc.createOffer(iceRestart)
    }

    /** answer が届くまで、同じ offer を繰り返し送信する。サーバーは、切断中の相手へのメッセージを保存しない。 */
    private fun sendOffer() {
        offerTimer?.cancel()
        rtc.localSdp?.let { send(RtcOffer(id, it)) }
        offerTimer = loop.schedule(OFFER_RETRY) { sendOffer() }
    }

    private fun handleState(state: RtcConnection.State) {
        val next = if (state == RtcConnection.State.CONNECTED) IceState.CONNECTED else IceState.DISCONNECTED
        val first = iceState == null
        // 最初の接続が完了するまでは、途中で失敗しても、接続の開始からの制限時間を適用し続ける。
        if (iceState != next && !(first && next == IceState.DISCONNECTED)) {
            iceState = next
            if (next == IceState.CONNECTED) connectionTimer?.cancel()
            else startConnectionTimer(RECONNECT_TIMEOUT, EndReason.CONNECTION_LOST)
            onIceStateChange()
            // 音声がつながってから、親に確認画面の操作を説明できるようにする。
            if (first) screen.request()
        }
        // ICE restart が失敗すると再び FAILED になるため、制限時間に達するまで繰り返す。
        if (state == RtcConnection.State.FAILED) restartIce()
    }

    private fun startConnectionTimer(timeout: Long, reason: EndReason) {
        connectionTimer?.cancel()
        connectionTimer = loop.schedule(timeout) { onTimeout(reason) }
    }

    private companion object {
        const val OFFER_RETRY = 5_000L

        /** 接続の開始から最初の接続までの制限時間。サーバーと同じ値とする。 */
        const val CONNECT_TIMEOUT = 30_000L

        /** 切断から復帰までの制限時間。サーバーと同じ値とする。 */
        const val RECONNECT_TIMEOUT = 60_000L

        val ICE_UFRAG = Regex("^a=ice-ufrag:.*$", RegexOption.MULTILINE)
    }
}
