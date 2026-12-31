package app.oyasapo

import android.content.Context
import android.media.projection.MediaProjection
import android.util.Log
import app.oyasapo.call.RtcConnection
import app.oyasapo.call.protocol.IceServer
import org.webrtc.AddIceObserver
import org.webrtc.DataChannel
import org.webrtc.DefaultVideoEncoderFactory
import org.webrtc.EglBase
import org.webrtc.IceCandidate
import org.webrtc.Logging
import org.webrtc.MediaConstraints
import org.webrtc.MediaStream
import org.webrtc.MediaStreamTrack
import org.webrtc.PeerConnection
import org.webrtc.PeerConnectionFactory
import org.webrtc.RtpParameters
import org.webrtc.RtpTransceiver.RtpTransceiverDirection
import org.webrtc.RtpTransceiver.RtpTransceiverInit
import org.webrtc.SdpObserver
import org.webrtc.SessionDescription
import org.webrtc.VideoCodecInfo
import org.webrtc.VideoEncoderFactory
import org.webrtc.VideoTrack
import org.webrtc.audio.JavaAudioDeviceModule
import app.oyasapo.call.protocol.IceCandidate as Candidate

/** 端末の音声と画面を送受信する WebRTC。テストでは、ネイティブライブラリを使用しない実装に置き換える。 */
interface DeviceRtcFactory : RtcConnection.Factory {
    /** 端末の画面の取得を開始する。戻り値を閉じると停止する。 */
    fun captureScreen(projection: MediaProjection): AutoCloseable

    /** 子の音声の出力を停止または再開する。 */
    fun muteOutput(muted: Boolean)
}

/** io.github.webrtc-sdk:android による WebRTC の接続を作成する。 */
class AndroidRtcFactory(private val context: Context) : DeviceRtcFactory {
    private val factory: PeerConnectionFactory
    private val eglContext: EglBase.Context
    private val audioDevice: JavaAudioDeviceModule

    init {
        val options = PeerConnectionFactory.InitializationOptions.builder(context)
        // 配布版では、WebRTC の内部のログを出力しない。
        if (!BuildConfig.DEBUG) options.setInjectableLogger({ _, _, _ -> }, Logging.Severity.LS_NONE)
        PeerConnectionFactory.initialize(options.createInitializationOptions())
        eglContext = EglBase.create().eglBaseContext
        // 端末がハードウェアのエコー除去とノイズ抑制に対応している場合は、それを使用する(既定の動作)。
        audioDevice = JavaAudioDeviceModule.builder(context).createAudioDeviceModule()
        factory = PeerConnectionFactory.builder()
            .setAudioDeviceModule(audioDevice)
            .setVideoEncoderFactory(ScreenEncoderFactory(eglContext))
            .createPeerConnectionFactory()
    }

    private val screenSource = factory.createVideoSource(/* isScreencast = */ true)

    override fun create(iceServers: List<IceServer>, listener: RtcConnection.Listener): RtcConnection =
        AndroidRtcConnection(factory, factory.createVideoTrack("screen", screenSource), iceServers, listener)

    override fun captureScreen(projection: MediaProjection) =
        ScreenCapturer(context, eglContext, screenSource.capturerObserver, projection)

    override fun muteOutput(muted: Boolean) = audioDevice.setSpeakerMute(muted)
}

/** 画面共有に使用するコーデックを、優先する順(H.264、VP8)に並べる。H.264 はハードウェアのエンコーダーだけを使用する。 */
private class ScreenEncoderFactory(eglContext: EglBase.Context) : VideoEncoderFactory {
    private val encoders = DefaultVideoEncoderFactory(eglContext, true, false)

    override fun createEncoder(info: VideoCodecInfo) = encoders.createEncoder(info)

    override fun getSupportedCodecs(): Array<VideoCodecInfo> {
        val codecs = encoders.supportedCodecs
        return listOf("H264", "VP8").flatMap { name -> codecs.filter { it.name == name } }.toTypedArray()
    }
}

private class AndroidRtcConnection(
    factory: PeerConnectionFactory,
    private val screen: VideoTrack,
    iceServers: List<IceServer>,
    private val listener: RtcConnection.Listener,
) : RtcConnection {
    private val audioSource = factory.createAudioSource(
        MediaConstraints().apply {
            for (name in listOf("googEchoCancellation", "googNoiseSuppression", "googAutoGainControl")) {
                mandatory += MediaConstraints.KeyValuePair(name, "true")
            }
        },
    )
    private val microphone = factory.createAudioTrack("microphone", audioSource)
    private val connection = checkNotNull(
        factory.createPeerConnection(PeerConnection.RTCConfiguration(iceServers.map(::convert)), Observer()),
    ) { "WebRTC の接続を作成できませんでした" }

    init {
        connection.addTransceiver(microphone, RtpTransceiverInit(RtpTransceiverDirection.SEND_RECV))
    }

    /** 画面共有の開始時に再ネゴシエーションを行わないように、映像も最初の offer に含める。 */
    private val screenSender = connection.addTransceiver(
        MediaStreamTrack.MediaType.MEDIA_TYPE_VIDEO, RtpTransceiverInit(RtpTransceiverDirection.SEND_ONLY),
    ).sender

    override val localSdp: String? get() = connection.localDescription?.description

    override fun createOffer(iceRestart: Boolean) {
        if (iceRestart) connection.restartIce()
        connection.setLocalDescription(SetObserver("setLocalDescription") { listener.onOfferReady() })
    }

    override fun setAnswer(sdp: String) = connection.setRemoteDescription(
        SetObserver("setRemoteDescription") {}, SessionDescription(SessionDescription.Type.ANSWER, sdp),
    )

    override fun addCandidate(candidate: Candidate) = connection.addIceCandidate(
        IceCandidate(candidate.sdpMid.orEmpty(), candidate.sdpMLineIndex ?: -1, candidate.candidate),
        object : AddIceObserver {
            override fun onAddSuccess() = Unit

            // ICE restart より前の古い candidate。接続には影響しない。
            override fun onAddFailure(error: String?) = Unit
        },
    )

    override fun setScreenEnabled(enabled: Boolean) {
        screenSender.setTrack(if (enabled) screen else null, /* takeOwnership = */ false)
        if (!enabled) return
        val parameters = screenSender.parameters
        // 文字の判読を優先し、帯域が不足した場合はフレームレートを下げる。
        parameters.degradationPreference = RtpParameters.DegradationPreference.MAINTAIN_RESOLUTION
        parameters.encodings.forEach { it.maxBitrateBps = MAX_SCREEN_BITRATE }
        if (!screenSender.setParameters(parameters)) Log.w(TAG, "映像の送信の設定を変更できませんでした")
    }

    override fun close() {
        connection.dispose()
        screen.dispose()
        microphone.dispose()
        audioSource.dispose()
    }

    private fun convert(server: IceServer) = PeerConnection.IceServer.builder(server.urls)
        .setUsername(server.username.orEmpty())
        .setPassword(server.credential.orEmpty())
        .createIceServer()

    private inner class Observer : PeerConnection.Observer {
        override fun onIceCandidate(candidate: IceCandidate) =
            listener.onCandidate(Candidate(candidate.sdp, candidate.sdpMid, candidate.sdpMLineIndex))

        override fun onIceGatheringChange(state: PeerConnection.IceGatheringState) {
            if (state == PeerConnection.IceGatheringState.COMPLETE) listener.onCandidate(null)
        }

        override fun onConnectionChange(state: PeerConnection.PeerConnectionState) {
            Log.i(TAG, "WebRTC の接続の状態: $state")
            when (state) {
                PeerConnection.PeerConnectionState.CONNECTED -> RtcConnection.State.CONNECTED
                PeerConnection.PeerConnectionState.DISCONNECTED -> RtcConnection.State.DISCONNECTED
                PeerConnection.PeerConnectionState.FAILED -> RtcConnection.State.FAILED
                else -> null
            }?.let(listener::onStateChange)
        }

        override fun onSignalingChange(state: PeerConnection.SignalingState) = Unit
        override fun onIceConnectionChange(state: PeerConnection.IceConnectionState) = Unit
        override fun onIceConnectionReceivingChange(receiving: Boolean) = Unit
        override fun onIceCandidatesRemoved(candidates: Array<IceCandidate>) = Unit
        override fun onAddStream(stream: MediaStream) = Unit
        override fun onRemoveStream(stream: MediaStream) = Unit
        override fun onDataChannel(channel: DataChannel) = Unit
        override fun onRenegotiationNeeded() = Unit
    }

    private class SetObserver(private val name: String, private val onSuccess: () -> Unit) : SdpObserver {
        override fun onSetSuccess() = onSuccess()

        // error には SDP の一部が含まれる場合があるため、ログに出力しない。
        override fun onSetFailure(error: String?) {
            Log.w(TAG, "WebRTC の処理に失敗しました: $name")
        }

        override fun onCreateSuccess(description: SessionDescription?) = Unit
        override fun onCreateFailure(error: String?) = onSetFailure(error)
    }

    private companion object {
        const val MAX_SCREEN_BITRATE = 2_000_000
    }
}
