package app.oyasapo.call.e2e

import app.oyasapo.call.RtcConnection
import app.oyasapo.call.protocol.IceCandidate
import app.oyasapo.call.protocol.IceServer
import dev.onvoid.webrtc.CreateSessionDescriptionObserver
import dev.onvoid.webrtc.PeerConnectionFactory
import dev.onvoid.webrtc.PeerConnectionObserver
import dev.onvoid.webrtc.RTCConfiguration
import dev.onvoid.webrtc.RTCIceCandidate
import dev.onvoid.webrtc.RTCIceConnectionState
import dev.onvoid.webrtc.RTCIceGatheringState
import dev.onvoid.webrtc.RTCIceServer
import dev.onvoid.webrtc.RTCOfferOptions
import dev.onvoid.webrtc.RTCRtpTransceiver
import dev.onvoid.webrtc.RTCRtpTransceiverDirection
import dev.onvoid.webrtc.RTCRtpTransceiverInit
import dev.onvoid.webrtc.RTCSdpType
import dev.onvoid.webrtc.RTCSessionDescription
import dev.onvoid.webrtc.SetSessionDescriptionObserver
import dev.onvoid.webrtc.media.MediaType
import dev.onvoid.webrtc.media.audio.AudioTrack
import dev.onvoid.webrtc.media.audio.CustomAudioSource
import dev.onvoid.webrtc.media.audio.HeadlessAudioDeviceModule
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.sin

/** マイクの代わりに 440Hz の音を送信し、受信した音の大きさを記録する。 */
class JvmAudioDevice {
    val factory = PeerConnectionFactory(HeadlessAudioDeviceModule())
    val source = CustomAudioSource()

    /** 受信した音声の振幅の合計。無音の場合は増えない。 */
    val receivedLevel = AtomicLong()
    private var position = 0L

    init {
        Executors.newSingleThreadScheduledExecutor { Thread(it, "tone").apply { isDaemon = true } }
            .scheduleAtFixedRate(::pushTone, 0, 10, TimeUnit.MILLISECONDS)
    }

    private fun pushTone() {
        val frames = SAMPLE_RATE / 100
        val buffer = ByteBuffer.allocate(frames * 2).order(ByteOrder.LITTLE_ENDIAN)
        repeat(frames) {
            buffer.putShort((8000 * sin(2 * PI * 440 * position++ / SAMPLE_RATE)).toInt().toShort())
        }
        source.pushAudio(buffer.array(), 16, SAMPLE_RATE, 1, frames)
    }

    fun receive(data: ByteArray, bitsPerSample: Int) {
        if (bitsPerSample != 16) return
        val samples = ByteBuffer.wrap(data).order(ByteOrder.LITTLE_ENDIAN).asShortBuffer()
        var sum = 0L
        while (samples.hasRemaining()) sum += abs(samples.get().toInt())
        receivedLevel.addAndGet(sum)
    }

    private companion object {
        const val SAMPLE_RATE = 48_000
    }
}

/** JVM 用の WebRTC による実装。transceiver の構成は Android 版と同じとする。 */
class JvmRtcConnection(
    device: JvmAudioDevice,
    screen: JvmScreen,
    private val network: UdpNetwork,
    iceServers: List<IceServer>,
    private val listener: RtcConnection.Listener,
) : RtcConnection {
    private val connection = device.factory.createPeerConnection(
        RTCConfiguration().apply {
            this.iceServers = iceServers.map { server ->
                RTCIceServer().apply {
                    urls = server.urls
                    username = server.username
                    password = server.credential
                }
            }
        },
        object : PeerConnectionObserver {
            // 中継を経由するため、端末の candidate は子に通知しない。
            override fun onIceCandidate(candidate: RTCIceCandidate) = Unit

            override fun onIceGatheringChange(state: RTCIceGatheringState) {
                if (state == RTCIceGatheringState.COMPLETE) listener.onCandidate(null)
            }

            override fun onIceConnectionChange(state: RTCIceConnectionState) {
                when (state) {
                    RTCIceConnectionState.CONNECTED, RTCIceConnectionState.COMPLETED -> RtcConnection.State.CONNECTED
                    RTCIceConnectionState.DISCONNECTED -> RtcConnection.State.DISCONNECTED
                    RTCIceConnectionState.FAILED -> RtcConnection.State.FAILED
                    else -> null
                }?.let(listener::onStateChange)
            }

            override fun onTrack(transceiver: RTCRtpTransceiver) {
                (transceiver.receiver.track as? AudioTrack)
                    ?.addSink { data, bitsPerSample, _, _, _ -> device.receive(data, bitsPerSample) }
            }
        },
    )

    init {
        val microphone = device.factory.createAudioTrack("microphone", device.source)
        connection.addTransceiver(microphone, direction(RTCRtpTransceiverDirection.SEND_RECV))
    }

    private val screenTrack = device.factory.createVideoTrack("screen", screen.source)
    private val screenSender =
        connection.addTransceiver(MediaType.VIDEO, direction(RTCRtpTransceiverDirection.SEND_ONLY)).sender

    override val localSdp: String? get() = connection.localDescription?.sdp?.let(::removeCandidates)

    override fun createOffer(iceRestart: Boolean) {
        val options = RTCOfferOptions().apply { this.iceRestart = iceRestart }
        connection.createOffer(options, object : CreateSessionDescriptionObserver {
            override fun onSuccess(description: RTCSessionDescription) =
                connection.setLocalDescription(description, onSet("setLocalDescription") { listener.onOfferReady() })

            override fun onFailure(error: String) = report("createOffer")
        })
    }

    override fun setAnswer(sdp: String) = connection.setRemoteDescription(
        RTCSessionDescription(RTCSdpType.ANSWER, network.routeSdp(sdp)), onSet("setRemoteDescription") {},
    )

    override fun addCandidate(candidate: IceCandidate) {
        val routed = network.route(candidate) ?: return
        connection.addIceCandidate(
            RTCIceCandidate(routed.sdpMid.orEmpty(), routed.sdpMLineIndex ?: -1, routed.candidate),
        )
    }

    override fun setScreenEnabled(enabled: Boolean) = screenSender.replaceTrack(if (enabled) screenTrack else null)

    override fun close() = connection.close()

    private fun direction(value: RTCRtpTransceiverDirection) = RTCRtpTransceiverInit().apply { direction = value }

    private fun onSet(name: String, action: () -> Unit) = object : SetSessionDescriptionObserver {
        override fun onSuccess() = action()
        override fun onFailure(error: String) = report(name)
    }

    private fun report(name: String) = System.err.println("WebRTC の処理に失敗しました: $name")
}
