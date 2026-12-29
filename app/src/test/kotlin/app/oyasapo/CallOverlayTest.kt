package app.oyasapo

import android.app.Application
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.view.WindowManager.LayoutParams
import android.widget.TextView
import androidx.test.core.app.ApplicationProvider
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import org.robolectric.shadow.api.Shadow
import org.robolectric.shadows.ShadowSettings
import org.robolectric.shadows.ShadowWindowManagerImpl

/** AQUOS sense4 に近い画面の大きさと、実際の文字の大きさで確認する。 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(application = Application::class, qualifiers = "w360dp-h720dp-xhdpi", sdk = [29, 36])
class CallOverlayTest {
    private val context = ApplicationProvider.getApplicationContext<Application>()
    private val windows = Shadow.extract<ShadowWindowManagerImpl>(context.getSystemService(WindowManager::class.java))
    private var ended = 0
    private val overlay = CallOverlay(context) { ended++ }

    private val view: View get() = windows.views.single()
    private val density get() = context.resources.displayMetrics.density
    private fun text(id: Int) = view.findViewById<TextView>(id).text.toString()

    @Before
    fun allow() = ShadowSettings.setCanDrawOverlays(true)

    @Test
    fun showsNameAndEndButton() {
        overlay.update("太郎")
        assertEquals("太郎さん", text(R.id.peer_name))
        assertEquals("終了", text(R.id.end_call))
        view.findViewById<View>(R.id.end_call).performClick()
        assertEquals(1, ended)

        overlay.update("太郎")
        assertEquals(1, windows.views.size)
        overlay.update(null)
        assertEquals(0, windows.views.size)
    }

    /** ボタンの外側の操作とキー入力は、背後のアプリに渡す。 */
    @Test
    fun doesNotBlockOtherApps() {
        overlay.update("太郎")
        val params = view.layoutParams as LayoutParams
        assertEquals(LayoutParams.TYPE_APPLICATION_OVERLAY, params.type)
        val flags = LayoutParams.FLAG_NOT_FOCUSABLE or LayoutParams.FLAG_NOT_TOUCH_MODAL
        assertEquals(flags, params.flags and flags)
        assertEquals(Gravity.TOP or Gravity.END, params.gravity)
        assertEquals(LayoutParams.WRAP_CONTENT, params.width)
        assertEquals(LayoutParams.WRAP_CONTENT, params.height)
    }

    /** 名前が長く、文字サイズが2倍の場合も、画面の幅の3分の1を超えない。 */
    @Test
    fun staysSmall() {
        for (scale in listOf(1f, 2f)) {
            RuntimeEnvironment.setFontScale(scale)
            overlay.update("あ".repeat(40))
            overlay.refresh()
            view.measure(View.MeasureSpec.UNSPECIFIED, View.MeasureSpec.UNSPECIFIED)
            assertTrue("幅 ${view.measuredWidth / density}dp", view.measuredWidth <= 120 * density)
            val button = view.findViewById<View>(R.id.end_call)
            assertTrue(button.measuredHeight >= 48 * density && button.measuredWidth >= 64 * density)
        }
    }

    @Test
    fun followsPermission() {
        ShadowSettings.setCanDrawOverlays(false)
        overlay.update("太郎")
        assertEquals(0, windows.views.size)
        ShadowSettings.setCanDrawOverlays(true)
        overlay.update("太郎")
        assertEquals(1, windows.views.size)
        // 通話中に許可が取り消された場合
        ShadowSettings.setCanDrawOverlays(false)
        overlay.update("太郎")
        assertEquals(0, windows.views.size)
    }
}
