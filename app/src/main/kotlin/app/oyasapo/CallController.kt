package app.oyasapo

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.net.ConnectivityManager
import android.net.Network
import android.os.Handler
import android.os.Looper
import android.util.Log
import androidx.core.app.NotificationManagerCompat
import app.oyasapo.call.CallSession
import app.oyasapo.call.EventLoop
import app.oyasapo.call.PairingResult
import app.oyasapo.call.Server
import app.oyasapo.call.SessionState
import app.oyasapo.call.Timer
import app.oyasapo.call.protocol.MissingItem
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient

/** 端末の登録と通話を、画面とサービスに提供する。メインスレッドで呼び出す。 */
class CallController(private val context: Context) {
    private val loop = MainEventLoop()
    private val store = RegistrationStore(context)
    private val server =
        Server(BuildConfig.SERVER_URL, "oya-sapo-android/${BuildConfig.VERSION_NAME}", OkHttpClient())
    private val rtcFactory by lazy { AndroidRtcFactory(context) }

    private var session: CallSession? = null
    private var visible = false

    private val mutableDeviceName = MutableStateFlow<String?>(null)
    private val mutableState = MutableStateFlow<SessionState>(SessionState.Closed)
    private val mutableMissing = MutableStateFlow(missingItems())

    /** 登録済みの端末名。登録していない場合は null。 */
    val deviceName: StateFlow<String?> = mutableDeviceName.asStateFlow()
    val state: StateFlow<SessionState> = mutableState.asStateFlow()
    val missing: StateFlow<Set<MissingItem>> = mutableMissing.asStateFlow()

    init {
        store.load()?.let(::startSession)
        context.getSystemService(ConnectivityManager::class.java)
            .registerDefaultNetworkCallback(object : ConnectivityManager.NetworkCallback() {
                override fun onAvailable(network: Network) = loop.post { session?.onNetworkAvailable() }
            })
    }

    /** アプリの画面が表示されたとき、または非表示になったときに呼び出す。 */
    fun setVisible(visible: Boolean) {
        this.visible = visible
        if (visible) refreshMissing()
        session?.setVisible(visible)
        // 前回の開始に失敗した場合に備える。
        if (visible && state.value.isCallActive) CallService.start(context)
    }

    /** 権限の要求の結果と、設定画面での変更を反映する。 */
    fun refreshMissing() {
        mutableMissing.value = missingItems()
        session?.setMissing(missing.value)
    }

    fun end() {
        session?.end()
    }

    /** 端末を登録する。成功した場合は null を返す。 */
    suspend fun pair(code: String, name: String): PairingResult.Failure? {
        // 途中で画面が切り替わっても、サーバーが発行したトークンを保存する。
        return withContext(NonCancellable) {
            when (val result = withContext(Dispatchers.IO) { server.pair(code, name) }) {
                is PairingResult.Failure -> result
                is PairingResult.Success -> {
                    val registration = Registration(name.trim(), result.token)
                    withContext(Dispatchers.IO) { store.save(registration) }
                    startSession(registration)
                    null
                }
            }
        }
    }

    private fun startSession(registration: Registration) {
        session?.close()
        lateinit var next: CallSession
        next = CallSession(
            loop = loop,
            openWebSocket = { server.openWebSocket(registration.token, it) },
            rtcFactory = { servers, listener -> rtcFactory.create(servers, listener) },
            audio = AndroidCallAudio(context),
            log = { Log.i(TAG, it) },
            onStateChange = { if (session === next) handleState(it) },
        )
        session = next
        mutableDeviceName.value = registration.deviceName
        next.setMissing(missing.value)
        if (visible) next.setVisible(true)
    }

    private fun handleState(state: SessionState) {
        val wasActive = mutableState.value.isCallActive
        mutableState.value = state
        if (state.isCallActive && !wasActive) CallService.start(context)
    }

    /** 「他のアプリの上に重ねて表示」と「使用していないアプリ」の制限は、案内画面とあわせて追加する(作業順序4)。 */
    private fun missingItems(): Set<MissingItem> = buildSet {
        if (context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            add(MissingItem.MICROPHONE)
        }
        if (!NotificationManagerCompat.from(context).areNotificationsEnabled()) add(MissingItem.NOTIFICATIONS)
    }

    private class MainEventLoop : EventLoop {
        private val handler = Handler(Looper.getMainLooper())

        override fun schedule(delayMillis: Long, task: () -> Unit): Timer {
            val runnable = Runnable(task)
            handler.postDelayed(runnable, delayMillis)
            return Timer { handler.removeCallbacks(runnable) }
        }
    }
}

const val TAG = "oya-sapo"
