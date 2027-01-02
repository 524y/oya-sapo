package app.oyasapo

import android.Manifest.permission.RECORD_AUDIO
import android.app.Activity
import android.app.Notification
import android.app.NotificationManager
import android.content.Intent
import android.graphics.Color
import android.media.AudioManager
import android.media.projection.MediaProjection
import android.net.ConnectivityManager
import android.net.Network
import android.os.Build
import android.os.Looper
import android.text.Spanned
import android.text.style.ForegroundColorSpan
import androidx.test.core.app.ApplicationProvider
import app.oyasapo.call.RtcConnection
import app.oyasapo.call.SessionState
import app.oyasapo.call.protocol.CallEnded
import app.oyasapo.call.protocol.CallStarted
import app.oyasapo.call.protocol.EndReason
import app.oyasapo.call.protocol.IceCandidate
import app.oyasapo.call.protocol.IceServer
import app.oyasapo.call.protocol.Message
import app.oyasapo.call.protocol.ViewerPresence
import app.oyasapo.call.protocol.encodeMessage
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.android.controller.ServiceController
import org.robolectric.annotation.Config
import org.robolectric.annotation.Implementation
import org.robolectric.annotation.Implements
import org.robolectric.shadows.ShadowNetwork
import org.robolectric.shadows.ShadowNotificationManager
import org.robolectric.shadows.ShadowPowerManager
import org.robolectric.shadows.ShadowSettings
import java.io.IOException
import java.time.Duration

/** サーバーと WebRTC を置き換え、通話の開始から終了までの、サービス、通知、画面の取得、自動ロックの防止を確認する。 */
@RunWith(RobolectricTestRunner::class)
@Config(
    application = CallTestApplication::class, sdk = [26, 29, 36], qualifiers = "ja",
    shadows = [
        FakeMediaProjectionManager::class, FakeMediaProjection::class, FakeVirtualDisplay::class,
        FakeNotificationManager::class,
    ],
)
class CallTest {
    private val app = ApplicationProvider.getApplicationContext<CallTestApplication>()
    private val controller get() = app.controller
    private val socket get() = app.sockets.last()
    private val rtc get() = app.rtc
    private val notifications = app.getSystemService(NotificationManager::class.java)
    private val notification get() = notifications.activeNotifications.single().notification
    private val screenLock get() = ShadowPowerManager.getLatestWakeLock()
    private lateinit var service: ServiceController<CallService>

    @Before
    fun setUp() {
        FakeMediaProjectionManager.reset()
        ShadowSettings.setCanDrawOverlays(true)
        shadowOf(app).grantPermissions(RECORD_AUDIO)
        controller.startSession(Registration("母のスマホ", "token"))
    }

    private fun idle(seconds: Long = 0) = shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(seconds))

    private fun open() {
        controller.setVisible(true)
        socket.accept()
        idle()
    }

    private fun deliver(message: Message) {
        socket.deliver(message)
        idle()
    }

    private fun changeIce(state: RtcConnection.State) {
        rtc.listener.onStateChange(state)
        idle()
    }

    /** 音声がつながった状態まで進める。 */
    private fun startCall() {
        open()
        assertFalse(screenLock.isHeld)
        deliver(ViewerPresence(standby = true, displayName = "太郎", busy = false))
        assertTrue("発信の時点から、自動ロックを防止する", screenLock.isHeld)
        service = Robolectric.buildService(CallService::class.java, Intent()).create().startCommand(0, 1)
        deliver(CallStarted("c-1", emptyList(), "太郎"))
        changeIce(RtcConnection.State.CONNECTED)
    }

    /** 確認画面で許可し、アプリが背面に移動した状態まで進める。 */
    private fun shareScreen() {
        val consent = Robolectric.buildActivity(ScreenConsentActivity::class.java).setup().get()
        val request = shadowOf(consent).nextStartedActivityForResult
        shadowOf(consent).receiveResult(request.intent, Activity.RESULT_OK, Intent())
        service.startCommand(0, 2)
        controller.setVisible(false)
        idle()
    }

    private fun assertRunning(text: String = "画面が見えています") {
        assertTrue(rtc.capturing)
        assertFalse(rtc.closed)
        assertCallNotification(text)
        assertTrue(screenLock.isHeld)
        assertFalse(shadowOf(service.get()).isStoppedBySelf)
    }

    private fun assertStopped() {
        assertEquals(SessionState.Closed, controller.state.value)
        assertFalse(rtc.capturing)
        assertTrue(FakeMediaProjectionManager.projections.single().stopped)
        assertTrue(rtc.closed)
        assertFalse(screenLock.isHeld)
        assertTrue(shadowOf(service.get()).isStoppedBySelf)
    }

    private fun assertCallNotification(text: String) {
        assertEquals("太郎さん", notification.extras.getString(Notification.EXTRA_TITLE))
        assertEquals(text, notification.extras.getString(Notification.EXTRA_TEXT))
        val end = notification.actions.single().title
        assertEquals("通話終了", end.toString())
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            assertEquals(Notification.CallStyle::class.java.name, notification.extras.getString(Notification.EXTRA_TEMPLATE))
        } else {
            val color = (end as Spanned).getSpans(0, end.length, ForegroundColorSpan::class.java).single()
            assertEquals("背景色の上で読める色にする", Color.WHITE, color.foregroundColor)
        }
    }

    @Test
    fun stopsEverythingWhenServerEndsCall() {
        startCall()
        shareScreen()
        assertRunning()
        deliver(CallEnded("c-1", EndReason.MAX_DURATION))
        assertStopped()
    }

    /** 端末の回線が切断され、サーバーからの終了の通知を受信できない場合 */
    @Test
    fun stopsEverythingWhenOffline() {
        startCall()
        shareScreen()
        socket.fail()
        changeIce(RtcConnection.State.DISCONNECTED)
        idle(59)
        assertRunning("つなぎ直しています")
        idle(1)
        assertStopped()
    }

    /** 子がページを開き直した可能性がある場合は、マイクと画面の取得を停止してから、待機の通知を待つ。 */
    @Test
    fun waitsForViewerInBackground() {
        startCall()
        shareScreen()
        deliver(CallEnded("c-1", EndReason.CONNECTION_LOST))
        assertFalse(rtc.capturing)
        assertTrue(rtc.closed)
        assertEquals("発信中は、終了ボタンを表示しない", null, notification.actions)
        assertEquals(AudioManager.MODE_NORMAL, app.getSystemService(AudioManager::class.java).mode)
        assertFalse(shadowOf(service.get()).isStoppedBySelf)
        idle(29)
        assertFalse(shadowOf(service.get()).isStoppedBySelf)
        idle(1)
        assertStopped()
    }

    /** サービスが通話の終了を処理する前に次の発信が始まった場合は、サービスを停止しない。 */
    @Test
    fun keepsServiceForNextCall() {
        startCall()
        socket.deliver(CallEnded("c-1", EndReason.ENDED_BY_VIEWER))
        socket.deliver(ViewerPresence(standby = true, displayName = "花子", busy = false))
        shadowOf(Looper.getMainLooper()).runOneTask()
        assertFalse(controller.state.value.isCallActive)
        idle()
        assertTrue(controller.state.value.isCallActive)
        assertFalse(shadowOf(service.get()).isStoppedBySelf)
    }

    @Test
    fun showsWhetherScreenIsVisibleInNotification() {
        startCall()
        assertCallNotification("画面は見えていません")
        val startedAt = notification.`when`
        idle(5)
        shareScreen()
        assertCallNotification("画面が見えています")
        changeIce(RtcConnection.State.DISCONNECTED)
        assertCallNotification("つなぎ直しています")
        assertEquals("経過時間を継続して表示する", startedAt, notification.`when`)
        assertEquals(
            "音と割り込む表示を出さない",
            NotificationManager.IMPORTANCE_LOW, notifications.getNotificationChannel(notification.channelId).importance,
        )
    }

    @Test
    fun endsCallFromNotification() {
        startCall()
        shareScreen()
        service.withIntent(shadowOf(notification.actions.single().actionIntent).savedIntent).startCommand(0, 3)
        idle()
        assertFalse(controller.state.value.isCallActive)
        assertFalse(rtc.capturing)
        assertTrue(rtc.closed)
        assertTrue(shadowOf(service.get()).isStoppedBySelf)
    }

    /** 電池の設定などで OS がフォアグラウンドサービスを解除した後も、通話を継続し、終了時にサービスを停止する。 */
    @Test
    fun continuesCallWhenNotificationIsRejected() {
        startCall()
        shareScreen()
        (shadowOf(notifications) as FakeNotificationManager).rejectsCallStyle = true
        changeIce(RtcConnection.State.DISCONNECTED)
        assertRunning("画面が見えています")
        deliver(CallEnded("c-1", EndReason.MAX_DURATION))
        assertStopped()
    }

    @Test
    fun allowsScreenToTurnOffWhenParentEnds() {
        startCall()
        controller.end()
        assertFalse(screenLock.isHeld)
    }

    /** コールバックの登録の直後は、現在の回線が通知される。 */
    @Test
    fun reconnectsOnlyWhenNetworkChanges() {
        val callback = shadowOf(app.getSystemService(ConnectivityManager::class.java)).networkCallbacks.single()
        fun available(network: Network) {
            callback.onAvailable(network)
            idle()
        }
        val wifi = ShadowNetwork.newInstance(1)
        startCall()
        available(wifi)
        available(wifi)
        assertEquals(1, app.sockets.size)
        assertEquals(listOf(false), rtc.offers)

        callback.onLost(wifi)
        available(ShadowNetwork.newInstance(2))
        assertEquals(2, app.sockets.size)
        assertTrue(app.sockets.first().cancelled)
        rtc.listener.onOfferReady()
        idle()
        assertEquals("最初の offer の交換が完了してから、ICE restart を行う", listOf(false), rtc.offers)
        assertTrue(screenLock.isHeld)
    }
}

/** Android 12 以降の OS と同じように、フォアグラウンドサービスの通知ではない通話用の通知を拒否する。 */
@Implements(NotificationManager::class)
class FakeNotificationManager : ShadowNotificationManager() {
    var rejectsCallStyle = false

    @Implementation
    override fun notify(tag: String?, id: Int, notification: Notification) {
        if (rejectsCallStyle && notification.actions != null) throw IllegalArgumentException()
        super.notify(tag, id, notification)
    }
}

/** サーバーと WebRTC を置き換えたアプリ */
class CallTestApplication : OyaSapoApplication() {
    val sockets = mutableListOf<TestSocket>()
    val rtc = TestRtc()

    override fun createController() = CallController(
        this,
        client = object : OkHttpClient() {
            override fun newWebSocket(request: Request, listener: WebSocketListener) =
                TestSocket(request, listener).also { sockets += it }
        },
        createRtcFactory = { rtc },
    )
}

class TestSocket(private val request: Request, private val listener: WebSocketListener) : WebSocket {
    var cancelled = false
        private set

    fun accept() = listener.onOpen(
        this, Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(101).message("").build(),
    )

    fun deliver(message: Message) = listener.onMessage(this, encodeMessage(message))
    fun fail() = listener.onFailure(this, IOException(), null)

    override fun request() = request
    override fun queueSize() = 0L
    override fun send(text: String) = true
    override fun send(bytes: ByteString) = true
    override fun close(code: Int, reason: String?) = true
    override fun cancel() {
        cancelled = true
    }
}

/** 1回の通話だけに使用する WebRTC の接続 */
class TestRtc : DeviceRtcFactory, RtcConnection {
    lateinit var listener: RtcConnection.Listener
        private set
    val offers = mutableListOf<Boolean>()
    var capturing = false
        private set
    var closed = false
        private set

    override fun create(iceServers: List<IceServer>, listener: RtcConnection.Listener) = apply { this.listener = listener }

    override fun captureScreen(projection: MediaProjection): AutoCloseable {
        capturing = true
        return AutoCloseable { capturing = false }
    }

    override fun muteOutput(muted: Boolean) = Unit

    override val localSdp = "offer"
    override fun createOffer(iceRestart: Boolean) {
        offers += iceRestart
    }

    override fun setAnswer(sdp: String) = Unit
    override fun addCandidate(candidate: IceCandidate) = Unit
    override fun setScreenEnabled(enabled: Boolean) = Unit
    override fun close() {
        closed = true
    }
}
