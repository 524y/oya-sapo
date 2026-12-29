package app.oyasapo

import android.Manifest
import android.content.Intent
import android.media.AudioManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.getValue
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.oyasapo.call.protocol.MissingItem
import app.oyasapo.ui.OyaSapoApp
import app.oyasapo.ui.OyaSapoTheme

class MainActivity : ComponentActivity() {
    private val controller get() = (application as OyaSapoApplication).controller
    private val microphoneMissing get() = MissingItem.MICROPHONE in controller.missing.value

    private var requesting = false

    /** 確認画面が表示されなくなった場合に、設定画面を開くかどうか */
    private var opensSettings = false

    private val permissionRequest =
        registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
            requesting = false
            controller.refreshMissing()
            // 2回拒否すると、Android は確認画面を表示せずに拒否の結果を返す。
            if (opensSettings && microphoneMissing &&
                !shouldShowRequestPermissionRationale(Manifest.permission.RECORD_AUDIO)
            ) {
                startActivity(
                    Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", packageName, null)),
                )
            }
        }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        volumeControlStream = AudioManager.STREAM_VOICE_CALL
        setContent {
            val deviceName by controller.deviceName.collectAsStateWithLifecycle()
            val state by controller.state.collectAsStateWithLifecycle()
            val missing by controller.missing.collectAsStateWithLifecycle()
            OyaSapoTheme {
                OyaSapoApp(
                    deviceName = deviceName,
                    state = state,
                    microphoneMissing = MissingItem.MICROPHONE in missing,
                    onEnd = controller::end,
                    onAllowMicrophone = { requestPermissions(opensSettings = true) },
                    onPair = { code, name ->
                        controller.pair(code, name).also { if (it == null) requestPermissions(opensSettings = false) }
                    },
                )
            }
        }
    }

    override fun onStart() {
        super.onStart()
        controller.setVisible(true)
        if (controller.deviceName.value != null) requestPermissions(opensSettings = false)
    }

    override fun onStop() {
        super.onStop()
        // 画面の回転では、通話も待機も中断しない。
        if (!isChangingConfigurations) controller.setVisible(false)
    }

    private fun requestPermissions(opensSettings: Boolean) {
        // マイクが許可済みの場合は、通知の許可だけを求める確認画面を表示しない。親の操作を増やさないためである。
        if (requesting || !microphoneMissing) return
        requesting = true
        this.opensSettings = opensSettings
        permissionRequest.launch(
            buildList {
                add(Manifest.permission.RECORD_AUDIO)
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) add(Manifest.permission.POST_NOTIFICATIONS)
            }.toTypedArray(),
        )
    }
}
