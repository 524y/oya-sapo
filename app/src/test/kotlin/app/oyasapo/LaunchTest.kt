package app.oyasapo

import android.Manifest.permission.POST_NOTIFICATIONS
import android.Manifest.permission.RECORD_AUDIO
import android.app.Activity
import android.app.NotificationManager
import android.content.Intent
import android.content.pm.ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION
import android.content.pm.ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Looper
import android.provider.Settings
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.v2.createEmptyComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.lifecycle.Lifecycle
import androidx.test.core.app.ActivityScenario
import androidx.test.core.app.ApplicationProvider
import app.oyasapo.call.PairingResult
import app.oyasapo.call.ScreenCapture
import app.oyasapo.call.protocol.MissingItem
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.android.controller.ActivityController
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowSettings
import java.time.Duration

/** 最も古い版と targetSdk の版で、画面、権限の要求、サービスの動作を確認する。 */
@RunWith(RobolectricTestRunner::class)
@Config(
    sdk = [26, 29, 36],
    shadows = [FakeMediaProjectionManager::class, FakeMediaProjection::class, FakeVirtualDisplay::class],
)
class LaunchTest {
    @get:Rule
    val compose = createEmptyComposeRule()

    private val app = ApplicationProvider.getApplicationContext<OyaSapoApplication>()
    private val controller get() = app.controller
    private val hasNotificationPermission = Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU

    /** Android 9 以前は、許可がなくても背面から確認画面を表示できるため、案内しない。 */
    private val needsOverlayPermission = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q

    private fun launch(): ActivityScenario<MainActivity> = ActivityScenario.launch(MainActivity::class.java)

    private fun ActivityScenario<MainActivity>.reopen() {
        moveToState(Lifecycle.State.CREATED)
        moveToState(Lifecycle.State.RESUMED)
    }

    private fun ActivityScenario<MainActivity>.nextIntent(): Intent? {
        lateinit var activity: Activity
        onActivity { activity = it }
        return shadowOf(activity).nextStartedActivityForResult?.intent
    }

    private fun allowMicrophone() {
        shadowOf(app).grantPermissions(RECORD_AUDIO)
        if (hasNotificationPermission) shadowOf(app).grantPermissions(POST_NOTIFICATIONS)
        shadowOf(app.getSystemService(NotificationManager::class.java)).setNotificationsEnabled(true)
    }

    /** 設定画面で変更して戻るたびに、次の項目に進む。すべて完了すると、端末の登録に進む。 */
    @Test
    fun guidesThroughSetup() {
        val scenario = launch()
        compose.onNodeWithText("はじめの設定").assertIsDisplayed()
        compose.onNodeWithText("マイク").assertIsDisplayed()
        assertNull("押すまで確認画面を表示しない", scenario.nextIntent())
        compose.onNodeWithText("許可する").performClick()
        compose.waitForIdle()
        assertEquals("android.content.pm.action.REQUEST_PERMISSIONS", scenario.nextIntent()?.action)

        allowMicrophone()
        scenario.reopen()
        if (needsOverlayPermission) {
            compose.onNodeWithText("他のアプリの上に重ねて表示").assertIsDisplayed()
            compose.onNodeWithText("設定画面を開く").performScrollTo().performClick()
            compose.waitForIdle()
            assertEquals(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, scenario.nextIntent()?.action)

            ShadowSettings.setCanDrawOverlays(true)
            scenario.reopen()
        }
        if (MissingItem.UNUSED_APP_RESTRICTIONS in controller.missing.value) {
            compose.onNodeWithText("使用していないときの制限の解除").assertIsDisplayed()
            compose.onNodeWithText("設定画面を開く").performScrollTo().performClick()
            compose.waitForIdle()
            assertEquals(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, scenario.nextIntent()?.action)
            compose.onNodeWithText("あとで設定する").performScrollTo().performClick()
        }
        compose.onNodeWithText("端末の登録").assertIsDisplayed()
        assertTrue(controller.setupCompleted.value)
    }

    /** 案内の完了後に許可が取り消された場合も、案内を自動で表示しない。 */
    @Test
    fun doesNotRepeatSetup() {
        controller.completeSetup()
        val scenario = launch()
        compose.onNodeWithText("端末の登録").assertIsDisplayed()
        assertTrue(MissingItem.MICROPHONE in controller.missing.value)
        assertEquals(needsOverlayPermission, MissingItem.OVERLAY in controller.missing.value)
        assertTrue("新しいプロセスでも保持する", DeviceSetup(app).completed)
        assertNull(scenario.nextIntent())
    }

    /** Robolectric では Android Keystore を使用できないため、鍵の作成に失敗する。 */
    @Test
    fun reportsKeystoreFailure() {
        val controller = CallController(app, clientReturning("token"))
        assertEquals(PairingResult.Failure.NOT_SAVED, runBlocking { controller.pair("12345678", "母のスマホ") })
        assertNull("登録済みとして扱わない", controller.deviceName.value)
    }

    private val authorizations = mutableListOf<String?>()

    /** 登録の要求に対して、指定した端末トークンを返す。 */
    private fun clientReturning(token: String) = OkHttpClient.Builder().addInterceptor { chain ->
        authorizations += chain.request().header("Authorization")
        Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1).code(201).message("")
            .body("""{"token":"$token"}""".toResponseBody()).build()
    }.build()

    /** 同じトークンが返された場合は、端末に保存せずに成功とする。Robolectric では、保存すると失敗する。 */
    @Test
    fun addsViewerToRegisteredDevice() {
        val controller = CallController(app, clientReturning("token"))
        controller.startSession(Registration("母のスマホ", "token"))
        assertNull(runBlocking { controller.pair("12345678", "母のスマホ") })
        assertEquals(listOf<String?>("Bearer token"), authorizations)
        assertEquals("母のスマホ", controller.deviceName.value)
    }

    /** サーバーで登録が解除されていた場合は、新しいトークンが返されるため、保存する。 */
    @Test
    fun registersAgainAfterRevocation() {
        val controller = CallController(app, clientReturning("new-token"))
        controller.startSession(Registration("母のスマホ", "token"))
        assertEquals(PairingResult.Failure.NOT_SAVED, runBlocking { controller.pair("12345678", "母のスマホ") })
    }

    /** 画面共有中は、OS が「他のアプリの上に重ねて表示」を一時的に許可するため、不足の判定を更新しない。 */
    @Test
    @Config(sdk = [29, 36])
    fun keepsOverlayStatusWhileSharing() {
        val setup = DeviceSetup(app)
        ShadowSettings.setCanDrawOverlays(false)
        var missing = emptySet<MissingItem>()
        setup.check(sharingScreen = false) { missing = it }
        assertTrue(MissingItem.OVERLAY in missing)
        ShadowSettings.setCanDrawOverlays(true)
        setup.check(sharingScreen = true) { missing = it }
        assertTrue(MissingItem.OVERLAY in missing)
        setup.check(sharingScreen = false) { missing = it }
        assertFalse(MissingItem.OVERLAY in missing)
    }

    /** サービスの開始より先に通話が終了した場合は、サービスも終了する。 */
    @Test
    fun stopsServiceWithoutCall() {
        val service = Robolectric.buildService(CallService::class.java, Intent()).create().startCommand(0, 1).get()
        assertNotNull(shadowOf(service).lastForegroundNotification)
        assertNotNull(service.getSystemService(NotificationManager::class.java).getNotificationChannel("call"))
        shadowOf(Looper.getMainLooper()).idle()
        assertTrue(shadowOf(service).isStoppedBySelf)
    }

    // --- 画面共有 ---

    private val events = mutableListOf<ScreenCapture.Event>()

    private fun openConsent(): Activity = buildConsent().get()

    private fun buildConsent(): ActivityController<ScreenConsentActivity> {
        FakeMediaProjectionManager.reset()
        controller.screenCapture.start { events += it }
        controller.screenCapture.request()
        // Android 9 以前では、背面でも確認画面を直接開く。この後に開く画面だけを確認するため、ここまでの記録を削除する。
        shadowOf(app).clearNextStartedActivities()
        return Robolectric.buildActivity(ScreenConsentActivity::class.java).setup()
    }

    private fun idle(seconds: Long) = shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(seconds))

    /** ホームキーなどの操作で、OS が確認画面を閉じた状態にする。 */
    private fun dismissRequest(consent: Activity) {
        @Suppress("DEPRECATION")
        app.sendBroadcast(Intent(Intent.ACTION_CLOSE_SYSTEM_DIALOGS))
        idle(0)
        shadowOf(consent).receiveResult(shadowOf(consent).nextStartedActivityForResult.intent, Activity.RESULT_CANCELED, null)
    }

    /** 画面共有の許可の結果を受け取ってから、mediaProjection 型を追加する。サービスの型は、Android 10 以降だけにある。 */
    @Test
    @Config(sdk = [29, 36])
    fun changesServiceType() {
        val microphone = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) FOREGROUND_SERVICE_TYPE_MICROPHONE else 0
        val service = Robolectric.buildService(CallService::class.java, Intent()).create().startCommand(0, 1)
        assertEquals(microphone, service.get().foregroundServiceType)

        val consent = openConsent()
        service.startCommand(0, 2)
        assertEquals("確認画面の表示中は変更しない", microphone, service.get().foregroundServiceType)

        val request = shadowOf(consent).nextStartedActivityForResult
        shadowOf(consent).receiveResult(request.intent, Activity.RESULT_OK, Intent())
        assertTrue(consent.isFinishing)
        // 取得した画面の変換には WebRTC のネイティブライブラリが必要なため、その直前までを確認する。
        FakeMediaProjectionManager.unavailable = true
        service.startCommand(0, 3)
        assertEquals(microphone or FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION, service.get().foregroundServiceType)
    }

    @Test
    fun reportsServiceFailure() {
        val consent = openConsent()
        shadowOf(consent).receiveResult(shadowOf(consent).nextStartedActivityForResult.intent, Activity.RESULT_OK, Intent())
        val service = Robolectric.buildService(CallService::class.java, Intent()).create()
        shadowOf(service.get()).setThrowInStartForeground(SecurityException())
        service.startCommand(0, 1)
        assertEquals(listOf(ScreenCapture.Event.FAILED), events)
        assertTrue(shadowOf(service.get()).isStoppedBySelf)
    }

    @Test
    fun deniesConsent() {
        val consent = openConsent()
        shadowOf(consent).receiveResult(shadowOf(consent).nextStartedActivityForResult.intent, Activity.RESULT_CANCELED, null)
        assertTrue(consent.isFinishing)
        assertEquals(listOf(ScreenCapture.Event.DENIED), events)
    }

    /** 結果は、非表示になる前に受け取る場合と、次に表示した時点で受け取る場合がある。 */
    @Test
    fun showsRequestAgainAfterHomeKey() {
        val consent = buildConsent().pause()
        val shadow = shadowOf(consent.get())
        dismissRequest(consent.get())
        consent.resume()
        idle(2)
        consent.pause().stop()
        idle(10)
        assertNull("ホーム画面の上には表示しない", shadow.nextStartedActivityForResult)

        consent.restart().start().resume()
        idle(0)
        val request = shadow.nextStartedActivityForResult
        assertNotNull(request)
        assertEquals(emptyList<ScreenCapture.Event>(), events)

        // 表示し直した確認画面では、キャンセルを拒否として扱う。
        consent.pause()
        shadow.receiveResult(request.intent, Activity.RESULT_CANCELED, null)
        assertEquals(listOf(ScreenCapture.Event.DENIED), events)
        assertTrue(consent.get().isFinishing)
        consent.resume()
        idle(10)
        assertNull(shadow.nextStartedActivityForResult)
    }

    /** 電源キーのメニューのように、確認画面だけが閉じて前面に残る場合 */
    @Test
    fun showsRequestAgainInForeground() {
        val consent = buildConsent().pause()
        dismissRequest(consent.get())
        consent.resume()
        idle(3)
        assertNotNull(shadowOf(consent.get()).nextStartedActivityForResult)
        assertEquals(emptyList<ScreenCapture.Event>(), events)
    }

    /** 回転で作り直しても、確認画面と通知を重ねて表示しない。 */
    @Test
    fun keepsRequestOnRotation() {
        val consent = buildConsent()
        assertNotNull(shadowOf(consent.get()).nextStartedActivityForResult)
        consent.recreate()
        idle(10)
        assertNull(shadowOf(consent.get()).nextStartedActivityForResult)
        assertTrue(shadowOf(app.getSystemService(NotificationManager::class.java)).allNotifications.isEmpty())
    }

    /** Android 14 以降では、1つのアプリだけの共有を選択できないようにする。 */
    @Test
    fun sharesEntireScreen() {
        val intent = shadowOf(openConsent()).nextStartedActivityForResult.intent
        val expected = app.getSystemService(MediaProjectionManager::class.java).createScreenCaptureIntent()
        assertEquals(expected.component, intent.component)
        val config = intent.extras?.keySet().orEmpty().find { it.contains("CONFIG") }
        assertEquals(Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE, config != null)
    }

    /** 確認画面を表示する前に通話が終了した場合は、何も表示しない。 */
    @Test
    fun closesConsentWithoutCall() {
        val consent = Robolectric.buildActivity(ScreenConsentActivity::class.java).create().get()
        assertTrue(consent.isFinishing)
        assertNull(shadowOf(consent).nextStartedActivityForResult)
    }
}
