package app.oyasapo

import android.app.Activity
import android.app.KeyguardManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import app.oyasapo.call.ScreenCapture
import app.oyasapo.call.ScreenCapture.Event

/**
 * MediaProjection による画面の取得。次の順に進める。
 *
 * 1. [ScreenConsentActivity] で、OS の確認画面を表示する。
 * 2. 許可されたら、[CallService] を mediaProjection 型に変更する。
 * 3. MediaProjection を取得して開始する。許可の結果と MediaProjection は1回だけ使用する。
 *
 * @param appVisible アプリの画面が表示されている場合は true を返す。
 * @param startCapturer 取得した画面の送信を準備する。戻り値を閉じると停止する。
 */
class AndroidScreenCapture(
    private val context: Context,
    private val appVisible: () -> Boolean,
    private val startCapturer: (MediaProjection) -> AutoCloseable,
) : ScreenCapture {
    private class Consent(var activity: Activity? = null, var visible: Boolean = false)
    private class Sharing(val projection: MediaProjection, val callback: MediaProjection.Callback, val capturer: AutoCloseable)

    private val handler = Handler(Looper.getMainLooper())
    private val keyguard = context.getSystemService(KeyguardManager::class.java)
    private val notifications = context.getSystemService(NotificationManager::class.java)
    private val projections = context.getSystemService(MediaProjectionManager::class.java)

    private var onEvent: ((Event) -> Unit)? = null

    /** 回答を待っている確認画面 */
    private var consent: Consent? = null

    /** 確認画面で許可された結果。サービスの型の変更が完了するまで保持する。 */
    private var permission: Intent? = null
    private var sharing: Sharing? = null

    private val notifyTask = Runnable(::notifyConsent)
    private val unlockReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) = emit(Event.UNLOCKED)
    }

    override val locked: Boolean get() = keyguard.isKeyguardLocked

    val isSharing: Boolean get() = sharing != null

    /** true の場合は、サービスに mediaProjection 型が必要になる。 */
    val needsProjectionService: Boolean get() = permission != null || sharing != null

    override fun start(onEvent: (Event) -> Unit) {
        this.onEvent = onEvent
        // ほかのアプリは送信できない通知のため、公開しても安全。送信元の SystemUI は OS 本体とは別の UID で
        // 動作するため、RECEIVER_NOT_EXPORTED では受信できない。
        ContextCompat.registerReceiver(
            context, unlockReceiver, IntentFilter(Intent.ACTION_USER_PRESENT), ContextCompat.RECEIVER_EXPORTED,
        )
    }

    override fun request() {
        if (needsProjectionService) return
        consent = consent ?: Consent()
        showConsent()
    }

    override fun stop() {
        onEvent = null
        context.unregisterReceiver(unlockReceiver)
        consent?.activity?.finishAndRemoveTask()
        closeConsent()
        permission = null
        stopSharing()
    }

    /** 確認画面への回答を待っている場合に、もう一度前面に表示する。 */
    fun showConsentAgain() {
        if (consent != null) showConsent()
    }

    // --- ScreenConsentActivity から呼び出す ---

    /** @return 回答を待っている確認画面がない場合は false */
    fun attachConsent(activity: Activity): Boolean {
        val consent = consent ?: return false
        consent.activity = activity
        return true
    }

    /** ほかのアプリの背面に隠れた場合も、通知から開き直せるようにする。 */
    fun setConsentVisible(activity: Activity, visible: Boolean) {
        val consent = consent?.takeIf { it.activity === activity } ?: return
        consent.visible = visible
        if (visible) cancelNotification()
    }

    /** @param permission 許可された場合は、OS の確認画面の結果 */
    fun answerConsent(activity: Activity, permission: Intent?) {
        if (consent?.activity !== activity) return
        closeConsent()
        if (permission == null) {
            emit(Event.DENIED)
        } else {
            this.permission = permission
            if (!CallService.start(context)) handleServiceFailure()
        }
    }

    // --- CallService から呼び出す ---

    /** サービスの型を [needsProjectionService] に合わせて設定した後に呼び出す。 */
    fun handleServiceReady() {
        val permission = permission ?: return
        this.permission = null
        val callback = Callback()
        var projection: MediaProjection? = null
        try {
            projection = checkNotNull(projections.getMediaProjection(Activity.RESULT_OK, permission))
            // Android 14 以降では、VirtualDisplay を作成する前に登録する必要がある。
            projection.registerCallback(callback, handler)
            sharing = Sharing(projection, callback, startCapturer(projection))
        } catch (error: RuntimeException) {
            Log.w(TAG, "画面の取得を開始できませんでした: ${error.javaClass.simpleName}")
            projection?.unregisterCallback(callback)
            projection?.stop()
            emit(Event.FAILED)
            return
        }
        emit(Event.STARTED)
    }

    fun handleServiceFailure() {
        if (permission == null) return
        permission = null
        emit(Event.FAILED)
    }

    private fun showConsent() {
        val allowed = appVisible() || Settings.canDrawOverlays(context)
        val shown = allowed && try {
            context.startActivity(ScreenConsentActivity.intent(context))
            true
        } catch (error: RuntimeException) {
            Log.w(TAG, "確認画面を表示できませんでした: ${error.javaClass.simpleName}")
            false
        }
        // 背面からの表示を独自に制限する端末では、例外が発生せずに表示されない場合がある。
        handler.removeCallbacks(notifyTask)
        handler.postDelayed(notifyTask, if (shown) CONSENT_TIMEOUT else 0)
    }

    /** 確認画面を表示できない場合に、親が通知から開けるようにする。 */
    private fun notifyConsent() {
        if (consent?.visible == true) return
        notifications.createNotificationChannel(
            NotificationChannel(
                CHANNEL, context.getString(R.string.notification_channel_screen), NotificationManager.IMPORTANCE_HIGH,
            ),
        )
        val open = PendingIntent.getActivity(
            context, 0, ScreenConsentActivity.intent(context), PendingIntent.FLAG_IMMUTABLE,
        )
        notifications.notify(
            NOTIFICATION_ID,
            NotificationCompat.Builder(context, CHANNEL)
                .setSmallIcon(R.drawable.ic_call_notification)
                .setColor(context.getColor(R.color.brand))
                .setContentTitle(context.getString(R.string.notification_screen_title))
                .setContentText(context.getString(R.string.notification_screen_text))
                .setContentIntent(open)
                .setCategory(NotificationCompat.CATEGORY_CALL)
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .build(),
        )
    }

    private fun closeConsent() {
        consent = null
        cancelNotification()
    }

    private fun cancelNotification() {
        handler.removeCallbacks(notifyTask)
        notifications.cancel(NOTIFICATION_ID)
    }

    private fun stopSharing() {
        val sharing = sharing ?: return
        this.sharing = null
        sharing.projection.unregisterCallback(sharing.callback)
        sharing.capturer.close()
        sharing.projection.stop()
    }

    private fun emit(event: Event) {
        onEvent?.invoke(event)
    }

    private inner class Callback : MediaProjection.Callback() {
        override fun onStop() {
            if (sharing?.callback !== this) return
            stopSharing()
            emit(Event.STOPPED)
        }
    }

    private companion object {
        const val CHANNEL = "screen"
        const val NOTIFICATION_ID = 2

        /** 確認画面の表示を要求してから、通知に切り替えるまでの時間 */
        const val CONSENT_TIMEOUT = 3_000L
    }
}
