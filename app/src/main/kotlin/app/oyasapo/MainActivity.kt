package app.oyasapo

import android.Manifest
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.util.Log
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.getValue
import androidx.core.content.IntentCompat
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.lifecycleScope
import app.oyasapo.call.protocol.MissingItem
import app.oyasapo.ui.OyaSapoApp
import app.oyasapo.ui.OyaSapoTheme
import kotlinx.coroutines.launch

class MainActivity : ComponentActivity() {
    private val controller get() = (application as OyaSapoApplication).controller
    private val packageUri get() = Uri.fromParts("package", packageName, null)

    /** @property settings 確認画面が表示されなくなった場合に開く設定画面 */
    private class PermissionRequest(val permission: String, val settings: Intent?)

    private var request: PermissionRequest? = null

    private val permissionRequest =
        registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
            controller.refreshMissing()
            val request = request ?: return@registerForActivityResult
            this.request = null
            // 2回拒否すると、Android は確認画面を表示せずに拒否の結果を返す。
            if (request.settings != null && !isGranted(request.permission) &&
                !shouldShowRequestPermissionRationale(request.permission)
            ) {
                open(request.settings)
            }
        }

    /** 「使用していないアプリ」の制限の設定画面は、結果を受け取る形で開く必要がある。設定の変更は onStart で反映する。 */
    private val unusedAppSettings = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) {}

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        volumeControlStream = AudioManager.STREAM_VOICE_CALL
        // 親が、操作していた画面にそのまま戻れるようにする。
        lifecycleScope.launch { controller.screenShared.collect { moveTaskToBack(true) } }
        setContent {
            val deviceName by controller.deviceName.collectAsStateWithLifecycle()
            val state by controller.state.collectAsStateWithLifecycle()
            val missing by controller.missing.collectAsStateWithLifecycle()
            val setupCompleted by controller.setupCompleted.collectAsStateWithLifecycle()
            OyaSapoTheme {
                OyaSapoApp(
                    deviceName = deviceName,
                    state = state,
                    missing = missing,
                    setupCompleted = setupCompleted,
                    onEnd = controller::end,
                    onAllowMicrophone = { requestMicrophone(opensSettings = true) },
                    onOpenSetting = ::openSetting,
                    onOpenAppInfo = { open(appInfo()) },
                    onSetupComplete = controller::completeSetup,
                    onPair = controller::pair,
                )
            }
        }
    }

    override fun onStart() {
        super.onStart()
        controller.setVisible(true)
        if (controller.setupCompleted.value && controller.deviceName.value != null) {
            requestMicrophone(opensSettings = false)
        }
    }

    override fun onStop() {
        super.onStop()
        // 画面の回転では、通話も待機も中断しない。
        if (!isChangingConfigurations) controller.setVisible(false)
    }

    /**
     * 初期設定の後にマイクの許可が取り消された場合に、もう一度許可を求める。マイクが許可済みの場合は、
     * ほかの設定が不足していても、親の操作を増やさないために何も表示しない。
     */
    private fun requestMicrophone(opensSettings: Boolean) {
        if (isGranted(Manifest.permission.RECORD_AUDIO)) return
        // 「使用していないアプリ」の制限は、通知の許可も同時に取り消す。
        request(
            Manifest.permission.RECORD_AUDIO, if (opensSettings) appInfo() else null,
            others = notificationPermission(),
        )
    }

    /** 初期設定の案内で選択した項目の、確認画面または設定画面を開く。 */
    private fun openSetting(item: MissingItem) {
        when (item) {
            MissingItem.MICROPHONE -> request(Manifest.permission.RECORD_AUDIO, appInfo())
            MissingItem.NOTIFICATIONS -> {
                val settings = Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                    .putExtra(Settings.EXTRA_APP_PACKAGE, packageName)
                val permission = notificationPermission().firstOrNull()
                // 許可済みでも、通知の設定で無効にされている場合がある。
                if (permission == null || isGranted(permission)) open(settings) else request(permission, settings)
            }
            // Android 11 以降では、アプリの一覧が開く。
            MissingItem.OVERLAY -> open(Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, packageUri))
            MissingItem.UNUSED_APP_RESTRICTIONS ->
                open(IntentCompat.createManageUnusedAppRestrictionsIntent(this, packageName), unusedAppSettings::launch)
        }
    }

    private fun request(permission: String, settings: Intent?, others: List<String> = emptyList()) {
        if (request != null) return
        request = PermissionRequest(permission, settings)
        permissionRequest.launch((listOf(permission) + others).toTypedArray())
    }

    private fun open(intent: Intent, start: (Intent) -> Unit = ::startActivity) {
        try {
            start(intent)
        } catch (error: ActivityNotFoundException) {
            Log.w(TAG, "設定画面を開けませんでした: ${error.javaClass.simpleName}")
        }
    }

    private fun appInfo() = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, packageUri)

    private fun notificationPermission() =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) listOf(Manifest.permission.POST_NOTIFICATIONS)
        else emptyList()

    private fun isGranted(permission: String) = checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED
}
