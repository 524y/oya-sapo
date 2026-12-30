package app.oyasapo.call

import app.oyasapo.call.protocol.IceCandidate
import app.oyasapo.call.protocol.IceServer

/**
 * 1回の通話で使用する WebRTC の接続。端末ごとの実装は、音声(sendrecv)と映像(sendonly)の
 * transceiver を作成し、呼び出された順に処理する。
 */
interface RtcConnection {
    /** 適用済みの offer。収集済みの candidate を含む。 */
    val localSdp: String?

    /** offer を作成して適用し、完了後に [Listener.onOfferReady] を呼び出す。 */
    fun createOffer(iceRestart: Boolean)

    fun setAnswer(sdp: String)

    fun addCandidate(candidate: IceCandidate)

    /** 端末の画面の送信を開始または停止する。再ネゴシエーションは行わない。 */
    fun setScreenEnabled(enabled: Boolean)

    fun close()

    /**
     * ICE だけの状態(iceConnectionState)ではなく、DTLS も含む接続の状態(connectionState)を使用する。
     * libwebrtc の iceConnectionState は、一度 FAILED になると、接続が回復するまで次の FAILED を通知しない。
     * このため、ICE restart の失敗を検知できない。
     */
    enum class State { CONNECTED, DISCONNECTED, FAILED }

    /** どのスレッドからも呼び出せる。 */
    interface Listener {
        fun onOfferReady()

        /** candidate の収集が完了した場合は null を指定する。 */
        fun onCandidate(candidate: IceCandidate?)

        fun onStateChange(state: State)
    }

    fun interface Factory {
        fun create(iceServers: List<IceServer>, listener: Listener): RtcConnection
    }
}
