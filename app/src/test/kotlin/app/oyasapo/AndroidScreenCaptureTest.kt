package app.oyasapo

import android.app.Activity
import android.app.Application
import android.app.KeyguardManager
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.os.Looper
import android.os.PowerManager
import androidx.test.core.app.ApplicationProvider
import app.oyasapo.call.ScreenCapture.Event
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowSettings
import java.time.Duration

/** 確認画面の表示、許可の結果の処理、停止の順序を確認する。OS の確認画面と取得した画面は、エミュレーターと実機で確認する。 */
@RunWith(RobolectricTestRunner::class)
@Config(
    application = Application::class, sdk = [26, 29, 36],
    shadows = [FakeMediaProjectionManager::class, FakeMediaProjection::class, FakeVirtualDisplay::class],
)
class AndroidScreenCaptureTest {
    private val context = ApplicationProvider.getApplicationContext<Application>()
    private val notifications = shadowOf(context.getSystemService(NotificationManager::class.java))
    private val events = mutableListOf<Event>()
    private var appVisible = true
    private var capturing = false
    private val capture = AndroidScreenCapture(context, { appVisible }) {
        capturing = true
        AutoCloseable { capturing = false }
    }
    private val activity = Robolectric.buildActivity(Activity::class.java).get()
    private val projection get() = FakeMediaProjectionManager.projections.last()

    @Before
    fun start() {
        FakeMediaProjectionManager.reset()
        ShadowSettings.setCanDrawOverlays(false)
        capture.start { events += it }
    }

    private fun idle(seconds: Long = 0) = shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(seconds))
    private fun notificationTitle() =
        notifications.allNotifications.singleOrNull()?.extras?.getString("android.title")

    private fun assertConsentStarted() {
        val intent = shadowOf(context).nextStartedActivity
        assertEquals(ScreenConsentActivity::class.java.name, intent.component?.className)
        assertTrue(intent.flags and Intent.FLAG_ACTIVITY_NEW_TASK != 0)
    }

    private fun allow() {
        capture.request()
        assertTrue(capture.attachConsent(activity))
        capture.answerConsent(activity, Intent())
    }

    private fun share() {
        allow()
        capture.handleServiceReady()
    }

    @Test
    fun startsAfterServiceIsReady() {
        capture.request()
        assertConsentStarted()
        assertTrue(capture.attachConsent(activity))
        assertFalse(capture.needsProjectionService)

        capture.answerConsent(activity, Intent())
        assertTrue(capture.needsProjectionService)
        assertEquals(CallService::class.java.name, shadowOf(context).nextStartedService.component?.className)
        assertEquals("サービスの準備が完了するまで、取得を開始しない", emptyList<Event>(), events)

        capture.handleServiceReady()
        assertEquals(listOf(Event.STARTED), events)
        assertTrue(capturing)
        assertTrue(projection.hasCallback)

        // アプリを開き直すたびに呼び出されても、二重に開始しない。
        capture.handleServiceReady()
        assertEquals(1, FakeMediaProjectionManager.projections.size)
    }

    @Test
    fun reportsDenial() {
        capture.request()
        capture.attachConsent(activity)
        capture.answerConsent(activity, null)
        assertEquals(listOf(Event.DENIED), events)
        assertFalse(capture.needsProjectionService)
        // 確認画面を閉じたときの2回目の通知は無視する。
        capture.answerConsent(activity, null)
        assertEquals(1, events.size)
    }

    @Test
    fun reportsServiceFailure() {
        allow()
        capture.handleServiceFailure()
        assertEquals(listOf(Event.FAILED), events)
        assertFalse(capture.needsProjectionService)
    }

    @Test
    fun reportsProjectionFailure() {
        FakeMediaProjectionManager.unavailable = true
        share()
        assertEquals(listOf(Event.FAILED), events)
        assertFalse(capture.needsProjectionService)
    }

    /** 停止した後の再開では、新しい許可の結果と MediaProjection を使用する。 */
    @Test
    fun startsAgainAfterStop() {
        share()
        val first = projection
        first.stopBySystem()
        assertEquals(listOf(Event.STARTED, Event.STOPPED), events)
        assertFalse(capturing)
        assertFalse(first.hasCallback)

        share()
        assertEquals(Event.STARTED, events.last())
        assertEquals(2, FakeMediaProjectionManager.projections.size)
        assertFalse(projection.stopped)
    }

    @Test
    fun stopsWithCall() {
        share()
        capture.stop()
        assertFalse(capturing)
        assertTrue(projection.stopped)
        assertEquals("終了後は通知しない", listOf(Event.STARTED), events)
        assertFalse(capture.needsProjectionService)
    }

    /** 許可の直後に通話が終了した場合は、取得を開始しない。 */
    @Test
    fun stopsBeforeServiceIsReady() {
        allow()
        capture.stop()
        capture.handleServiceReady()
        assertTrue(FakeMediaProjectionManager.projections.isEmpty())
    }

    @Test
    fun closesConsentWithCall() {
        capture.request()
        capture.attachConsent(activity)
        capture.stop()
        assertTrue(activity.isFinishing)

        // 前の通話の確認画面への回答を、次の通話で使用しない。
        capture.start { events += it }
        capture.answerConsent(activity, Intent())
        capture.request()
        capture.answerConsent(activity, Intent())
        assertFalse(capture.needsProjectionService)
        assertEquals(emptyList<Event>(), events)
    }

    /** 確認画面が作成される前に通話が終了した場合 */
    @Test
    fun rejectsConsentAfterCall() {
        capture.request()
        capture.stop()
        assertFalse(capture.attachConsent(activity))
    }

    @Test
    @Config(sdk = [29, 36])
    fun usesNotificationInBackground() {
        appVisible = false
        capture.request()
        idle()
        assertNull(shadowOf(context).nextStartedActivity)
        assertEquals("画面を見せる準備ができました", notificationTitle())
        val open = shadowOf(notifications.allNotifications.single().contentIntent).savedIntent
        assertEquals(ScreenConsentActivity::class.java.name, open.component?.className)

        // 通知から開いた場合も、アプリを開いた場合も、確認画面を表示する。
        appVisible = true
        capture.showConsentAgain()
        assertConsentStarted()
        capture.attachConsent(activity)
        capture.setConsentVisible(activity, true)
        assertNull(notificationTitle())
    }

    /** 確認画面がほかのアプリの背面に隠れている間に依頼を受けた場合も、通知を表示する。 */
    @Test
    @Config(sdk = [29, 36])
    fun usesNotificationForHiddenConsent() {
        capture.request()
        capture.attachConsent(activity)
        capture.setConsentVisible(activity, true)
        idle(10)
        assertNull(notificationTitle())
        capture.setConsentVisible(activity, false)
        appVisible = false
        capture.request()
        idle()
        assertEquals("画面を見せる準備ができました", notificationTitle())
        capture.answerConsent(activity, null)
        assertNull(notificationTitle())
    }

    /** 確認画面を表示してから、次に表示を開始した画面を確認できる状態にする。 */
    private fun openConsent() {
        capture.request()
        assertConsentStarted()
        capture.attachConsent(activity)
        capture.setConsentVisible(activity, true)
    }

    private fun assertNothingShown() {
        idle(10)
        assertNull(shadowOf(context).nextStartedActivity)
        assertNull(notificationTitle())
    }

    /** 確認画面の表示中にアプリの画面が前面に移動しても、アプリの画面では onStart が呼び出されない。 */
    @Test
    fun restoresConsentHiddenByApp() {
        openConsent()
        capture.setConsentVisible(activity, false)
        idle(1)
        assertConsentStarted()
        capture.setConsentVisible(activity, true)
        assertNothingShown()
    }

    /** 重ね表示の権限があっても、親が操作しているほかのアプリの上には表示しない。 */
    @Test
    fun usesNotificationForConsentHiddenByOtherApp() {
        ShadowSettings.setCanDrawOverlays(true)
        openConsent()
        capture.setConsentVisible(activity, false)
        appVisible = false
        idle(1)
        assertNull(shadowOf(context).nextStartedActivity)
        assertEquals("画面を見せる準備ができました", notificationTitle())
        capture.setConsentVisible(activity, true)
        assertNothingShown()
    }

    @Test
    fun doesNotRestoreAnsweredConsent() {
        openConsent()
        capture.answerConsent(activity, null)
        capture.setConsentVisible(activity, false)
        assertNothingShown()

        openConsent()
        capture.setConsentVisible(activity, false)
        capture.stop()
        assertNothingShown()
    }

    @Test
    fun restoresConsentAfterUnlock() {
        val keyguard = shadowOf(context.getSystemService(KeyguardManager::class.java))
        val power = shadowOf(context.getSystemService(PowerManager::class.java))
        openConsent()
        power.turnScreenOn(false)
        capture.setConsentVisible(activity, false)
        assertNothingShown()
        keyguard.setKeyguardLocked(true)
        power.turnScreenOn(true)
        capture.setConsentVisible(activity, false)
        assertNothingShown()

        // OS が確認画面を表示した場合は、もう一度表示しない。
        keyguard.setKeyguardLocked(false)
        context.sendBroadcast(Intent(Intent.ACTION_USER_PRESENT))
        idle()
        capture.setConsentVisible(activity, true)
        assertNothingShown()

        // OS が表示しない場合
        capture.setConsentVisible(activity, false)
        keyguard.setKeyguardLocked(true)
        assertNothingShown()
        keyguard.setKeyguardLocked(false)
        context.sendBroadcast(Intent(Intent.ACTION_USER_PRESENT))
        idle(1)
        assertConsentStarted()
    }

    /** Android 9 以前は、背面からの表示を制限しないため、重ね表示の権限は必要ない。 */
    @Test
    @Config(sdk = [26, 28])
    fun opensConsentFromBackgroundOnOldVersions() {
        appVisible = false
        capture.request()
        assertConsentStarted()
        idle(3)
        assertEquals("表示されない場合は通知する", "画面を見せる準備ができました", notificationTitle())
    }

    @Test
    fun opensConsentFromBackgroundWithOverlayPermission() {
        appVisible = false
        ShadowSettings.setCanDrawOverlays(true)
        capture.request()
        assertConsentStarted()
        idle(1)
        assertNull(notificationTitle())
        capture.attachConsent(activity)
        capture.setConsentVisible(activity, true)
        idle(10)
        assertNull(notificationTitle())
    }

    /** 端末が背面からの表示を拒否した場合は、3秒後に通知を表示する。 */
    @Test
    fun fallsBackToNotification() {
        appVisible = false
        ShadowSettings.setCanDrawOverlays(true)
        capture.request()
        idle(3)
        assertEquals("画面を見せる準備ができました", notificationTitle())
        capture.stop()
        assertNull(notificationTitle())
    }

    @Test
    fun doesNotShowConsentWithoutRequest() {
        capture.showConsentAgain()
        share()
        shadowOf(context).clearNextStartedActivities()
        capture.showConsentAgain()
        capture.request()
        assertNull(shadowOf(context).nextStartedActivity)
    }

    @Test
    fun detectsLock() {
        val keyguard = shadowOf(context.getSystemService(Context.KEYGUARD_SERVICE) as KeyguardManager)
        keyguard.setKeyguardLocked(true)
        assertTrue(capture.locked)
        keyguard.setKeyguardLocked(false)
        context.sendBroadcast(Intent(Intent.ACTION_USER_PRESENT))
        idle()
        assertFalse(capture.locked)
        assertEquals(listOf(Event.UNLOCKED), events)

        capture.stop()
        context.sendBroadcast(Intent(Intent.ACTION_USER_PRESENT))
        idle()
        assertEquals(1, events.size)
    }
}
