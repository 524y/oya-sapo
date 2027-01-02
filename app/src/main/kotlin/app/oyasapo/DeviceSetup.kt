package app.oyasapo

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.PackageManagerCompat
import androidx.core.content.UnusedAppRestrictionsConstants
import androidx.core.content.edit
import app.oyasapo.call.protocol.MissingItem
import java.util.concurrent.ExecutionException

/**
 * ほかのアプリの使用中に、確認画面を表示できる場合は true。
 *
 * Android 9 以前は、背面からの画面の表示を制限しないため、「他のアプリの上に重ねて表示」の許可は必要ない。
 */
fun canOpenFromBackground(context: Context): Boolean =
    Build.VERSION.SDK_INT < Build.VERSION_CODES.Q || Settings.canDrawOverlays(context)

/** 親の端末で不足している設定の確認と、初期設定の案内の状態。メインスレッドで使用する。 */
class DeviceSetup(private val context: Context) {
    private val preferences = context.getSharedPreferences("setup", Context.MODE_PRIVATE)
    private var overlayAllowed = false
    private var unusedAppRestricted = false

    /** 初期設定の案内が完了している場合は true。完了後は、許可が取り消されても案内を自動で表示しない。 */
    var completed: Boolean
        get() = preferences.getBoolean(COMPLETED, false)
        set(value) = preferences.edit { putBoolean(COMPLETED, value) }

    /**
     * 不足している設定を確認する。
     *
     * @param sharingScreen 画面共有中は、親が許可していない端末でも、OS が「他のアプリの上に重ねて表示」を
     *   一時的に許可する。この間は、最後に確認した結果を維持する。
     * @param onResult Android 10 では「使用していないアプリ」の制限の確認に時間がかかるため、完了後にもう一度呼び出す。
     */
    fun check(sharingScreen: Boolean, onResult: (Set<MissingItem>) -> Unit) {
        if (!sharingScreen) overlayAllowed = canOpenFromBackground(context)
        val status = PackageManagerCompat.getUnusedAppRestrictionsStatus(context)
        status.addListener(
            {
                unusedAppRestricted = try {
                    status.get() in UNUSED_APP_RESTRICTED
                } catch (_: ExecutionException) {
                    false
                }
                onResult(missingItems())
            },
            { task -> if (Looper.myLooper() == Looper.getMainLooper()) task.run() else mainHandler.post(task) },
        )
        if (!status.isDone) onResult(missingItems())
    }

    private fun missingItems(): Set<MissingItem> = buildSet {
        if (context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            add(MissingItem.MICROPHONE)
        }
        if (!NotificationManagerCompat.from(context).areNotificationsEnabled()) add(MissingItem.NOTIFICATIONS)
        if (!overlayAllowed) add(MissingItem.OVERLAY)
        if (unusedAppRestricted) add(MissingItem.UNUSED_APP_RESTRICTIONS)
    }

    private companion object {
        const val COMPLETED = "completed"
        val mainHandler = Handler(Looper.getMainLooper())
        val UNUSED_APP_RESTRICTED = setOf(
            UnusedAppRestrictionsConstants.API_30_BACKPORT,
            UnusedAppRestrictionsConstants.API_30,
            UnusedAppRestrictionsConstants.API_31,
        )
    }
}
