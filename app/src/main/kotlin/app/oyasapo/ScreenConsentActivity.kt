package app.oyasapo

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.media.projection.MediaProjectionConfig
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts

/**
 * OS の画面共有の確認画面を表示する、透明な画面。
 *
 * 親がほかのアプリを操作している間も、アプリの画面を前面に移動せずに確認画面だけを表示するため、
 * MainActivity とは別のタスクで表示する。
 */
class ScreenConsentActivity : ComponentActivity() {
    private val capture get() = (application as OyaSapoApplication).controller.screenCapture

    private val request = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        answer(if (result.resultCode == RESULT_OK) result.data else null)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (!capture.attachConsent(this)) {
            // 確認画面を表示する前に通話が終了した。
            finishAndRemoveTask()
        } else if (savedInstanceState == null) {
            try {
                request.launch(captureIntent())
            } catch (_: ActivityNotFoundException) {
                answer(null)
            }
        }
    }

    override fun onStart() {
        super.onStart()
        capture.setConsentVisible(this, true)
    }

    override fun onStop() {
        super.onStop()
        capture.setConsentVisible(this, false)
    }

    override fun onDestroy() {
        super.onDestroy()
        if (isFinishing) capture.answerConsent(this, null)
    }

    private fun answer(permission: Intent?) {
        capture.answerConsent(this, permission)
        finishAndRemoveTask()
    }

    private fun captureIntent(): Intent {
        val manager = getSystemService(MediaProjectionManager::class.java)
        // 1つのアプリだけの共有を選択できないようにし、画面全体に固定する。
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            manager.createScreenCaptureIntent(MediaProjectionConfig.createConfigForDefaultDisplay())
        } else {
            manager.createScreenCaptureIntent()
        }
    }

    companion object {
        /** 表示済みの場合は、既存の画面を前面に移動する。 */
        fun intent(context: Context): Intent =
            Intent(context, ScreenConsentActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }
}
