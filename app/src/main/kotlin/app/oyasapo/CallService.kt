package app.oyasapo

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.content.res.Configuration
import android.os.Build
import android.os.IBinder
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import app.oyasapo.call.SessionState
import app.oyasapo.ui.text
import kotlinx.coroutines.Job
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.launch

/** 通話の開始から終了まで、アプリが背面にある間もマイクと画面の取得を継続するためのフォアグラウンドサービス。 */
class CallService : Service() {
    private val scope = MainScope()
    private var updates: Job? = null
    private val controller get() = (application as OyaSapoApplication).controller
    private val overlay by lazy { CallOverlay(this) { controller.end() } }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_END) {
            controller.end()
            if (updates == null) stopSelf()
            return START_NOT_STICKY
        }
        if (!updateForeground() && updates == null) {
            stopSelf()
            return START_NOT_STICKY
        }
        updates = updates ?: scope.launch {
            combine(controller.state, controller.visible, ::Pair).collect { (state, visible) ->
                if (state.isCallActive) {
                    getSystemService(NotificationManager::class.java).notify(NOTIFICATION_ID, notification(state))
                    overlay.update((state as? SessionState.InCall)?.peerName.takeUnless { visible })
                } else if (!controller.state.value.isCallActive) {
                    // 通話の終了を処理する前に、次の通話が始まる場合がある。
                    stopSelf()
                }
            }
        }
        // 通話の情報はプロセスとともに失われるため、OS による再起動は行わない。
        return START_NOT_STICKY
    }

    /** 画面を取得する間は、サービスの型に mediaProjection を追加する。 */
    private fun updateForeground(): Boolean {
        val screenCapture = controller.screenCapture
        if (screenCapture.needsProjectionService) {
            if (startForeground(MICROPHONE_TYPE or ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION)) {
                screenCapture.handleServiceReady()
                return true
            }
            // 共有中に型を変更すると、OS が共有を停止する。
            if (screenCapture.isSharing) return false
            screenCapture.handleServiceFailure()
        }
        return startForeground(MICROPHONE_TYPE)
    }

    private fun startForeground(type: Int): Boolean = try {
        ServiceCompat.startForeground(this, NOTIFICATION_ID, notification(controller.state.value), type)
        true
    } catch (error: RuntimeException) {
        // アプリが背面に移動した直後など、OS が開始を拒否した場合。画面を表示している間は通話を継続できる。
        Log.w(TAG, "フォアグラウンドサービスを開始できませんでした: ${error.javaClass.simpleName}")
        false
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        overlay.refresh()
    }

    override fun onDestroy() {
        scope.cancel()
        overlay.update(null)
    }

    override fun onBind(intent: Intent?): IBinder? = null

    private fun notification(state: SessionState): Notification {
        getSystemService(NotificationManager::class.java).createNotificationChannel(
            NotificationChannel(CHANNEL, getString(R.string.notification_channel), NotificationManager.IMPORTANCE_LOW),
        )
        val open = PendingIntent.getActivity(
            this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE,
        )
        val end = PendingIntent.getService(
            this, 0, Intent(this, CallService::class.java).setAction(ACTION_END), PendingIntent.FLAG_IMMUTABLE,
        )
        return NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_call_notification)
            .setColor(getColor(R.color.brand))
            .setContentTitle(state.text(resources))
            .setContentIntent(open)
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setOngoing(true)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .apply { if (state is SessionState.InCall) addAction(0, getString(R.string.end_call), end) }
            .build()
    }

    companion object {
        private const val CHANNEL = "call"
        private const val NOTIFICATION_ID = 1
        private const val ACTION_END = "app.oyasapo.END_CALL"

        /** Android 10 には microphone 型がないため、型の指定を省略する。 */
        private val MICROPHONE_TYPE =
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
            else 0

        /**
         * サービスを開始する。実行中の場合は、サービスの型を現在の状態に合わせて変更する。
         * マイクを使用するサービスは背面から開始できないため、最初はアプリの画面を表示している間に呼び出す。
         */
        fun start(context: Context): Boolean = try {
            context.startService(Intent(context, CallService::class.java))
            true
        } catch (error: IllegalStateException) {
            Log.w(TAG, "サービスを開始できませんでした: ${error.javaClass.simpleName}")
            false
        }
    }
}
