package app.oyasapo

import android.content.Context
import android.graphics.Point
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.projection.MediaProjection
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Size
import android.view.Display
import android.view.Surface
import org.webrtc.CapturerObserver
import org.webrtc.EglBase
import org.webrtc.SurfaceTextureHelper
import org.webrtc.VideoFrame
import org.webrtc.VideoSink
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * 端末の画面を WebRTC の映像に変換する。作成すると開始し、[close] で停止する。メインスレッドで使用する。
 *
 * ライブラリ付属の ScreenCapturerAndroid は、画面の回転時に VirtualDisplay を作り直す。Android 14 以降では、
 * 同じ MediaProjection から2回作成できないため、使用しない。
 */
class ScreenCapturer(
    context: Context,
    eglContext: EglBase.Context,
    private val output: CapturerObserver,
    projection: MediaProjection,
) : AutoCloseable {
    private val helper = SurfaceTextureHelper.create("screen-capture", eglContext)
    private val mirror = try {
        ScreenMirror(context, projection) { size ->
            helper.setTextureSize(size.width, size.height)
            Surface(helper.surfaceTexture)
        }
    } catch (error: RuntimeException) {
        helper.dispose()
        throw error
    }

    init {
        output.onCapturerStarted(true)
        helper.startListening(FrameLimiter(helper.handler, helper::forceFrame, output::onFrameCaptured))
    }

    override fun close() {
        mirror.close()
        helper.stopListening()
        // 処理の途中のフレームがなくなってから戻る。
        helper.dispose()
        output.onCapturerStopped()
    }
}

/**
 * 端末の画面を Surface に複製し、端末が回転した場合は大きさを変更する。
 *
 * @param surface 指定した大きさの映像を受け取る Surface を作成する。
 */
class ScreenMirror(
    context: Context,
    private val projection: MediaProjection,
    private val surface: (Size) -> Surface,
) : AutoCloseable {
    private val displays = context.getSystemService(DisplayManager::class.java)
    private val density = context.resources.displayMetrics.densityDpi
    private var size = captureSize()
    private var target = surface(size)
    private var virtualDisplay: VirtualDisplay? =
        checkNotNull(createVirtualDisplay()) { "画面の取得を開始できませんでした" }

    private val listener = object : DisplayManager.DisplayListener {
        override fun onDisplayChanged(displayId: Int) {
            if (displayId == Display.DEFAULT_DISPLAY) resize()
        }

        override fun onDisplayAdded(displayId: Int) = Unit
        override fun onDisplayRemoved(displayId: Int) = Unit
    }

    init {
        displays.registerDisplayListener(listener, Handler(Looper.getMainLooper()))
    }

    override fun close() {
        displays.unregisterDisplayListener(listener)
        virtualDisplay?.release()
        target.release()
    }

    private fun createVirtualDisplay(): VirtualDisplay? = projection.createVirtualDisplay(
        "oya-sapo", size.width, size.height, density,
        DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR, target, null, null,
    )

    private fun resize() {
        val next = captureSize()
        if (next == size) return
        size = next
        val previous = target
        target = surface(next)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            // Android 14 以降では、同じ MediaProjection から2回作成できないため、再利用する。
            virtualDisplay?.resize(next.width, next.height, density)
            virtualDisplay?.surface = target
        } else {
            // Android 11 以前の resize() は、変更前の幅で映像を切り抜くため、作り直す。
            virtualDisplay?.release()
            virtualDisplay = try {
                createVirtualDisplay()
            } catch (_: SecurityException) {
                // 回転と同時に共有が停止した場合。停止は MediaProjection.Callback で通知される。
                null
            }
        }
        previous.release()
    }

    private fun captureSize(): Size {
        // WindowMetrics の値は、回転の通知より遅れて更新される場合がある。
        @Suppress("DEPRECATION")
        return captureSize(Point().also(displays.getDisplay(Display.DEFAULT_DISPLAY)::getRealSize))
    }
}

/**
 * 送信する映像の大きさ。縦横比を維持して短辺を 720px 以下にし、
 * ハードウェアのエンコーダーが対応する16の倍数に丸める。
 */
fun captureSize(display: Point): Size {
    val scale = min(1f, MAX_SHORT_SIDE / min(display.x, display.y))
    fun align(length: Int) = max(1, (length * scale / ALIGNMENT).roundToInt()) * ALIGNMENT
    return Size(align(display.x), align(display.y))
}

private const val MAX_SHORT_SIDE = 720f
private const val ALIGNMENT = 16

/**
 * フレームレートを制限し、画面が静止している間も最後のフレームを1秒ごとに送信する。
 *
 * OS は、画面の内容が変化したときだけフレームを生成する。再送しない場合、閲覧ページが最初の映像や
 * パケットの損失後のキーフレームを要求しても、次に画面が変化するまで表示されない。
 *
 * @param repeat 最後のフレームを、もう一度 [onFrame] に渡すように要求する。
 */
class FrameLimiter(
    private val handler: Handler,
    private val repeat: () -> Unit,
    private val output: (VideoFrame) -> Unit,
    private val now: () -> Long = System::nanoTime,
) : VideoSink {
    private var lastSent: Long? = null
    private val repeatTask = Runnable { repeat() }

    override fun onFrame(frame: VideoFrame) {
        val time = now()
        val elapsed = lastSent?.let { (time - it) / NANOS_PER_MILLI }
        handler.removeCallbacks(repeatTask)
        if (elapsed != null && elapsed < MIN_INTERVAL) {
            // 破棄したフレームが最後の変化だった場合も、その内容を送信する。
            handler.postDelayed(repeatTask, MIN_INTERVAL - elapsed)
            return
        }
        lastSent = time
        // 再送するフレームの時刻は元のままで、WebRTC は同じ時刻のフレームを破棄するため、時刻を設定し直す。
        output(VideoFrame(frame.buffer, frame.rotation, time))
        handler.postDelayed(repeatTask, REPEAT_INTERVAL)
    }

    private companion object {
        const val NANOS_PER_MILLI = 1_000_000L
        const val MIN_INTERVAL = 1_000L / 15
        const val REPEAT_INTERVAL = 1_000L
    }
}
