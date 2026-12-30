package app.oyasapo.call.e2e

import app.oyasapo.call.ScreenCapture
import app.oyasapo.call.ScreenCapture.Event
import dev.onvoid.webrtc.media.video.CustomVideoSource
import dev.onvoid.webrtc.media.video.NativeI420Buffer
import dev.onvoid.webrtc.media.video.VideoFrame
import java.nio.ByteBuffer
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/**
 * 端末の画面の代わりに、上半分が青、下半分が白の縦長の映像を送信する。
 *
 * 静止した画面を取得する Android 版と同じく、フレームを1秒ごとに送信する。
 *
 * @param onConsent 確認画面を表示するたびに呼び出す。
 */
class JvmScreen(private val onConsent: () -> Unit) : ScreenCapture {
    val source = CustomVideoSource()
    private var onEvent: ((Event) -> Unit)? = null
    private var consentVisible = false

    @Volatile
    var capturing = false
        private set

    override var locked = false
        private set

    init {
        Executors.newSingleThreadScheduledExecutor { Thread(it, "screen").apply { isDaemon = true } }
            .scheduleAtFixedRate({ if (capturing) pushFrame() }, 0, 1, TimeUnit.SECONDS)
    }

    override fun start(onEvent: (Event) -> Unit) {
        this.onEvent = onEvent
    }

    override fun request() {
        consentVisible = true
        onConsent()
    }

    override fun stop() {
        onEvent = null
        consentVisible = false
        capturing = false
    }

    // --- 親の操作と OS の動作 ---

    fun answer(allowed: Boolean) {
        check(consentVisible) { "確認画面が表示されていません" }
        consentVisible = false
        capturing = allowed
        onEvent?.invoke(if (allowed) Event.STARTED else Event.DENIED)
    }

    fun stopByUser() {
        if (!capturing) return
        capturing = false
        onEvent?.invoke(Event.STOPPED)
    }

    /** Android 15 QPR1 以降と同じく、ロックすると取得が停止する。 */
    fun lock() {
        locked = true
        stopByUser()
    }

    fun unlock() {
        locked = false
        onEvent?.invoke(Event.UNLOCKED)
    }

    private fun pushFrame() {
        val buffer = NativeI420Buffer.allocate(WIDTH, HEIGHT)
        // rgb(0, 128, 255) と白を BT.601 で変換した値
        fill(buffer.dataY, buffer.strideY, HEIGHT, 110, 235)
        fill(buffer.dataU, buffer.strideU, HEIGHT / 2, 204, 128)
        fill(buffer.dataV, buffer.strideV, HEIGHT / 2, 50, 128)
        val frame = VideoFrame(buffer, System.nanoTime())
        source.pushFrame(frame)
        frame.release()
    }

    private fun fill(plane: ByteBuffer, stride: Int, height: Int, top: Int, bottom: Int) {
        for (i in 0 until stride * height) plane.put(i, (if (i < stride * height / 2) top else bottom).toByte())
    }

    private companion object {
        const val WIDTH = 360
        const val HEIGHT = 640
    }
}
