package app.oyasapo

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.util.Log
import app.oyasapo.call.CallSession
import app.oyasapo.call.EventLoop
import app.oyasapo.call.PairingResult
import app.oyasapo.call.Server
import app.oyasapo.call.SessionState
import app.oyasapo.call.Timer
import app.oyasapo.call.protocol.MissingItem
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient

/** 端末の登録と通話を、画面とサービスに提供する。メインスレッドで呼び出す。 */
class CallController(
    private val context: Context,
    client: OkHttpClient = OkHttpClient(),
    createRtcFactory: () -> DeviceRtcFactory = { AndroidRtcFactory(context) },
) {
    private val loop = MainEventLoop()
    private val store = RegistrationStore(context)
    private val server =
        Server(BuildConfig.SERVER_URL, "oya-sapo-android/${BuildConfig.VERSION_NAME}", client)
    private val rtcFactory by lazy(createRtcFactory)
    private val setup = DeviceSetup(context)
    val screenCapture = AndroidScreenCapture(
        context, appVisible = { visible }, startCapturer = { rtcFactory.captureScreen(it) },
    )

    /**
     * 通話中に、画面が自動で消えてロックされることを防ぐ。
     *
     * 非推奨の API だが、代わりに推奨されている FLAG_KEEP_SCREEN_ON は、アプリのウィンドウが見えている間だけ機能する。
     * 通話中はアプリが背面にあり、表示中のウィンドウがないため、使用できない。
     */
    @Suppress("DEPRECATION")
    private val screenLock = context.getSystemService(PowerManager::class.java).newWakeLock(
        // 通話が終了した時点から、端末の設定の時間が経過するまでは、画面を消さない。
        PowerManager.SCREEN_BRIGHT_WAKE_LOCK or PowerManager.ON_AFTER_RELEASE, "oya-sapo:call",
    ).apply { setReferenceCounted(false) }

    private var session: CallSession? = null
    private var registration: Registration? = null

    /** アプリの画面が表示されている場合は true。 */
    private var visible = false

    private val mutableDeviceName = MutableStateFlow<String?>(null)
    private val mutableState = MutableStateFlow<SessionState>(SessionState.Closed)
    private val mutableMissing = MutableStateFlow<Set<MissingItem>>(emptySet())
    private val mutableSetupCompleted = MutableStateFlow(setup.completed)
    private val mutableScreenShared = MutableSharedFlow<Unit>(extraBufferCapacity = 1)

    /** 登録済みの端末名。登録していない場合は null。 */
    val deviceName: StateFlow<String?> = mutableDeviceName.asStateFlow()
    val state: StateFlow<SessionState> = mutableState.asStateFlow()
    val missing: StateFlow<Set<MissingItem>> = mutableMissing.asStateFlow()

    /** 初期設定の案内が完了している場合は true。 */
    val setupCompleted: StateFlow<Boolean> = mutableSetupCompleted.asStateFlow()

    /** 画面共有が始まるたびに通知する。 */
    val screenShared: SharedFlow<Unit> = mutableScreenShared.asSharedFlow()

    init {
        refreshMissing()
        store.load()?.let(::startSession)
        context.getSystemService(ConnectivityManager::class.java)
            .registerDefaultNetworkCallback(NetworkCallback(), Handler(Looper.getMainLooper()))
    }

    /** アプリの画面が表示されたとき、または非表示になったときに呼び出す。 */
    fun setVisible(visible: Boolean) {
        this.visible = visible
        if (visible) refreshMissing()
        session?.setVisible(visible)
        if (visible && state.value.isCallActive) {
            // 前回の開始に失敗した場合に備える。
            CallService.start(context)
            screenCapture.showConsentAgain()
        }
    }

    /** 権限の要求の結果と、設定画面での変更を反映する。 */
    fun refreshMissing() = setup.check(sharingScreen = screenCapture.isSharing) {
        mutableMissing.value = it
        session?.setMissing(it)
    }

    fun completeSetup() {
        setup.completed = true
        mutableSetupCompleted.value = true
    }

    fun end() {
        session?.end()
    }

    /**
     * コードを発行した子を、この端末を使用できる人に追加する。成功した場合は null を返す。
     *
     * 登録していない場合と、登録が解除されている場合は、新しい端末として登録する。
     */
    suspend fun pair(code: String, name: String): PairingResult.Failure? {
        // 途中で画面が切り替わっても、サーバーが発行したトークンを保存する。
        return withContext(NonCancellable) {
            val current = registration
            when (val result = withContext(Dispatchers.IO) { server.pair(code, name, current?.token) }) {
                is PairingResult.Failure -> result
                // 同じ端末のまま、使用できる人だけが増えた。保存と再接続は必要ない。
                is PairingResult.Success -> if (result.token == current?.token) null else {
                    val registration = Registration(name.trim(), result.token)
                    if (withContext(Dispatchers.IO) { store.save(registration) }) {
                        startSession(registration)
                        null
                    } else {
                        PairingResult.Failure.NOT_SAVED
                    }
                }
            }
        }
    }

    /** テストでは Android Keystore を使用できないため、直接呼び出す。 */
    internal fun startSession(registration: Registration) {
        session?.close()
        lateinit var next: CallSession
        next = CallSession(
            loop = loop,
            openWebSocket = { server.openWebSocket(registration.token, it) },
            rtcFactory = { servers, listener -> rtcFactory.create(servers, listener) },
            audio = AndroidCallAudio(context, muteOutput = { rtcFactory.muteOutput(it) }),
            screenCapture = screenCapture,
            log = { Log.i(TAG, it) },
            onStateChange = { if (session === next) handleState(it) },
        )
        session = next
        this.registration = registration
        mutableDeviceName.value = registration.deviceName
        next.setMissing(missing.value)
        if (visible) next.setVisible(true)
    }

    private fun handleState(state: SessionState) {
        val previous = mutableState.value
        mutableState.value = state
        if (state.isCallActive) screenLock.acquire(SCREEN_LOCK_TIMEOUT) else if (screenLock.isHeld) screenLock.release()
        if (state.isCallActive && !previous.isCallActive) CallService.start(context)
        if (state.sharesScreen && !previous.sharesScreen) mutableScreenShared.tryEmit(Unit)
    }

    private val SessionState.sharesScreen get() = this is SessionState.InCall && screenOffReason == null

    private inner class NetworkCallback : ConnectivityManager.NetworkCallback() {
        private var current: Network? = null

        /** 登録の直後に現在の回線が通知され、その後は、既定の回線が切り替わるたびに通知される。 */
        override fun onAvailable(network: Network) {
            val previous = current
            current = network
            if (previous == null || previous == network) session?.onNetworkAvailable() else session?.onNetworkChange()
        }
    }

    private class MainEventLoop : EventLoop {
        private val handler = Handler(Looper.getMainLooper())

        override fun schedule(delayMillis: Long, task: () -> Unit): Timer {
            val runnable = Runnable(task)
            handler.postDelayed(runnable, delayMillis)
            return Timer { handler.removeCallbacks(runnable) }
        }
    }

    private companion object {
        /** 解除できなかった場合に備えた上限。通話の上限の3時間より長くする。 */
        const val SCREEN_LOCK_TIMEOUT = 4 * 60 * 60_000L
    }
}

const val TAG = "oya-sapo"
