package app.oyasapo

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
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
import kotlinx.coroutines.launch

/** 通話の開始から終了まで、アプリが背面にある間もマイクの使用を継続するためのフォアグラウンドサービス。 */
class CallService : Service() {
    private val scope = MainScope()
    private var updates: Job? = null
    private val controller get() = (application as OyaSapoApplication).controller

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_END) {
            controller.end()
            if (updates == null) stopSelf()
            return START_NOT_STICKY
        }
        try {
            ServiceCompat.startForeground(this, NOTIFICATION_ID, notification(controller.state.value), SERVICE_TYPE)
        } catch (error: RuntimeException) {
            // アプリが背面に移動した直後など、OS が開始を拒否した場合。画面を表示している間は通話を継続できる。
            Log.w(TAG, "フォアグラウンドサービスを開始できませんでした: ${error.javaClass.simpleName}")
            stopSelf()
            return START_NOT_STICKY
        }
        updates = updates ?: scope.launch {
            controller.state.collect { state ->
                if (state.isCallActive) {
                    getSystemService(NotificationManager::class.java).notify(NOTIFICATION_ID, notification(state))
                } else {
                    stopSelf()
                }
            }
        }
        // 通話の情報はプロセスとともに失われるため、OS による再起動は行わない。
        return START_NOT_STICKY
    }

    override fun onDestroy() = scope.cancel()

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
        private val SERVICE_TYPE =
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
            else 0

        /** マイクを使用するサービスは背面から開始できないため、アプリの画面を表示している間に呼び出す。 */
        fun start(context: Context) {
            try {
                context.startService(Intent(context, CallService::class.java))
            } catch (error: IllegalStateException) {
                Log.w(TAG, "サービスを開始できませんでした: ${error.javaClass.simpleName}")
            }
        }
    }
}
