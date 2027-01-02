package app.oyasapo

import android.app.Application
import android.graphics.Point
import android.graphics.SurfaceTexture
import android.media.projection.MediaProjection
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Size
import android.view.Surface
import androidx.test.core.app.ApplicationProvider
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotSame
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadow.api.Shadow
import org.webrtc.VideoFrame
import java.time.Duration

/** 送信する映像の大きさ、回転、フレームの間隔を確認する。エンコードと画素は、エミュレーターと実機で確認する。 */
@RunWith(RobolectricTestRunner::class)
@Config(
    application = Application::class, sdk = [26, 29, 36],
    shadows = [FakeMediaProjectionManager::class, FakeMediaProjection::class, FakeVirtualDisplay::class],
)
class ScreenCapturerTest {
    private val looper = shadowOf(Looper.getMainLooper())

    @Test
    fun limitsShortSide() {
        assertEquals(Size(720, 1600), captureSize(Point(1080, 2400)))
        assertEquals(Size(1600, 720), captureSize(Point(2400, 1080)))
        // 16の倍数にならない場合は、最も近い値に丸める。
        assertEquals(Size(720, 1568), captureSize(Point(1080, 2340)))
        assertEquals(Size(720, 1152), captureSize(Point(1600, 2560)))
        // 小さい画面は拡大しない。
        assertEquals(Size(480, 800), captureSize(Point(480, 800)))
        assertEquals(Size(544, 960), captureSize(Point(540, 960)))
    }

    @Test
    @Config(qualifiers = "w360dp-h720dp-port-xxhdpi")
    fun resizesOnRotation() {
        // Android 11 以前の resize() は映像を正しく変更しないため、作り直す。
        val recreates = Build.VERSION.SDK_INT < Build.VERSION_CODES.S
        val projection = Shadow.newInstanceOf(MediaProjection::class.java)
        projection.registerCallback(object : MediaProjection.Callback() {}, null)
        val surfaces = mutableListOf<Surface>()
        val sizes = mutableListOf<Size>()
        val mirror = ScreenMirror(ApplicationProvider.getApplicationContext(), projection) { size ->
            sizes += size
            Surface(SurfaceTexture(0)).also { surfaces += it }
        }
        val fake = Shadow.extract<FakeMediaProjection>(projection)
        val first = fake.display!!
        assertEquals(listOf(720 to 1440), first.sizes)
        assertSame(surfaces[0], first.target)

        RuntimeEnvironment.setQualifiers("+land")
        looper.idle()
        val display = fake.display!!
        assertEquals(if (recreates) 2 else 1, fake.displays.size)
        assertEquals(if (recreates) listOf(1440 to 720) else listOf(720 to 1440, 1440 to 720), display.sizes)
        assertEquals("使用しなくなった VirtualDisplay を解放する", recreates, first.released)
        assertEquals(listOf(Size(720, 1440), Size(1440, 720)), sizes)
        assertNotSame(surfaces[0], surfaces[1])
        assertSame(surfaces[1], display.target)
        assertFalse(surfaces[0].isValid)

        mirror.close()
        assertTrue(display.released)
        RuntimeEnvironment.setQualifiers("+port")
        looper.idle()
        assertEquals("停止後は変更しない", 2, sizes.size)
    }

    /** 共有の停止が通知される前に回転した場合も、アプリを終了させない。 */
    @Test
    @Config(qualifiers = "w360dp-h720dp-port-xxhdpi")
    fun ignoresRotationAfterStop() {
        val projection = Shadow.newInstanceOf(MediaProjection::class.java)
        projection.registerCallback(object : MediaProjection.Callback() {}, null)
        val mirror = ScreenMirror(ApplicationProvider.getApplicationContext(), projection) { Surface(SurfaceTexture(0)) }
        projection.stop()
        RuntimeEnvironment.setQualifiers("+land")
        looper.idle()
        mirror.close()
        assertTrue(Shadow.extract<FakeMediaProjection>(projection).display!!.released)
    }

    private object Pixels : VideoFrame.Buffer {
        override fun getWidth() = 16
        override fun getHeight() = 16
        override fun toI420() = throw UnsupportedOperationException()
        override fun retain() = Unit
        override fun release() = Unit
        override fun cropAndScale(cropX: Int, cropY: Int, cropWidth: Int, cropHeight: Int, scaleWidth: Int, scaleHeight: Int) =
            throw UnsupportedOperationException()
    }

    /** 画面が変化したときだけフレームを生成し、forceFrame で最後のフレームを渡す端末 */
    private inner class Source {
        private var timeMillis = 1_000L
        private var lastTimestamp = 0L
        val sent = mutableListOf<Long>()
        val contents = mutableListOf<Long>()
        val limiter: FrameLimiter =
            FrameLimiter(Handler(Looper.getMainLooper()), ::deliver, ::receive) { timeMillis * 1_000_000 }

        private fun receive(frame: VideoFrame) {
            assertEquals("送信時の時刻を設定する", timeMillis * 1_000_000, frame.timestampNs)
            sent += timeMillis
            contents += lastTimestamp
        }

        private fun deliver() = limiter.onFrame(VideoFrame(Pixels, 0, lastTimestamp))

        fun change() {
            lastTimestamp = timeMillis
            deliver()
        }

        fun advance(millis: Int) = repeat(millis) {
            timeMillis++
            looper.idleFor(Duration.ofMillis(1))
        }
    }

    @Test
    fun repeatsStaticScreen() {
        val source = Source()
        source.advance(3_000)
        assertEquals("最初のフレームが届くまで再送しない", emptyList<Long>(), source.sent)
        source.change()
        source.advance(3_500)
        assertEquals(listOf(4_000L, 5_000L, 6_000L, 7_000L), source.sent)
        assertEquals(setOf(4_000L), source.contents.toSet())
    }

    @Test
    fun limitsFrameRate() {
        val source = Source()
        repeat(120) {
            source.change()
            source.advance(16)
        }
        // 1.92秒間
        assertTrue("${source.sent.size}", source.sent.size in 27..30)
        assertTrue(source.sent.zipWithNext { a, b -> b - a }.all { it >= 66 })
    }

    /** 間隔の制限で破棄したフレームが最後の変化だった場合も、その内容を送信する。 */
    @Test
    fun sendsLastChange() {
        val source = Source()
        source.change()
        source.advance(10)
        source.change()
        source.advance(100)
        assertEquals(listOf(1_000L, 1_066L), source.sent)
        assertEquals(1_010L, source.contents.last())
    }
}
