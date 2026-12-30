package app.oyasapo

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.media.projection.MediaProjectionConfig
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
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

    private val handler = Handler(Looper.getMainLooper())
    private val requestTask = Runnable(::showRequest)

    /** OS が確認画面を閉じて非表示になった後に、親が開き直した場合は true。 */
    private var reopened = false

    private val request = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        val permission = if (result.resultCode == RESULT_OK) result.data else null
        // OS が確認画面を閉じた場合も、拒否と同じ結果になる。親は回答していないため、onResume で表示し直す。
        if (permission != null || !capture.consentDismissed) answer(permission)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (!capture.attachConsent(this)) {
            // 確認画面を表示する前に通話が終了した。
            finishAndRemoveTask()
        } else if (savedInstanceState == null) {
            showRequest()
        }
    }

    override fun onRestart() {
        super.onRestart()
        reopened = capture.consentDismissed
    }

    override fun onStart() {
        super.onStart()
        capture.setConsentVisible(this, true)
    }

    override fun onResume() {
        super.onResume()
        // ホームキーで閉じた場合は、ホーム画面に移動する直前にも呼び出される。親の操作を妨げないように、
        // 前面に残ったことを確認してから表示する。
        if (capture.consentDismissed) handler.postDelayed(requestTask, if (reopened) 0 else REQUEST_DELAY)
    }

    override fun onPause() {
        super.onPause()
        handler.removeCallbacks(requestTask)
    }

    override fun onStop() {
        super.onStop()
        // 画面の回転では、作り直した画面がすぐに表示される。
        if (!isChangingConfigurations) capture.setConsentVisible(this, false)
    }

    override fun onDestroy() {
        super.onDestroy()
        if (isFinishing) capture.answerConsent(this, null)
    }

    private fun showRequest() {
        capture.consentDismissed = false
        reopened = false
        try {
            request.launch(captureIntent())
        } catch (_: ActivityNotFoundException) {
            answer(null)
        }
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
        /** OS が確認画面を閉じた後に、前面に残っていると判断するまでの時間 */
        private const val REQUEST_DELAY = 3_000L

        /** 表示済みの場合は、既存の画面を前面に移動する。 */
        fun intent(context: Context): Intent =
            Intent(context, ScreenConsentActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }
}
