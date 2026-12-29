package app.oyasapo.call

import app.oyasapo.call.protocol.CallMessage
import app.oyasapo.call.protocol.CallStarted
import app.oyasapo.call.protocol.IceCandidate
import app.oyasapo.call.protocol.IceState
import app.oyasapo.call.protocol.RtcIce
import app.oyasapo.call.protocol.RtcOffer

/**
 * 1回の通話の WebRTC 接続と、SDP と candidate の交換を管理する。
 *
 * @param send WebSocket が切断されている場合は false を返す。
 */
internal class ActiveCall(
    started: CallStarted,
    rtcFactory: RtcConnection.Factory,
    private val loop: EventLoop,
    private val send: (CallMessage) -> Boolean,
    private val onIceStateChange: () -> Unit,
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

    fun start() = createOffer(iceRestart = false)

    fun acceptAnswer(sdp: String) {
        // offer を再送した場合は、2件目の answer が届く。
        if (negotiation != Negotiation.WAITING_ANSWER) return
        negotiation = Negotiation.STABLE
        offerTimer?.cancel()
        rtc.setAnswer(sdp)
        remoteCandidates.forEach(rtc::addCandidate)
        remoteCandidates.clear()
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
        if (iceState != next) {
            iceState = next
            onIceStateChange()
        }
        if (state == RtcConnection.State.FAILED && negotiation == Negotiation.STABLE) createOffer(iceRestart = true)
    }

    private companion object {
        const val OFFER_RETRY = 5_000L
    }
}
