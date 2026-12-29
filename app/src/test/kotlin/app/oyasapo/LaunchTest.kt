package app.oyasapo

import android.app.NotificationManager
import android.content.Intent
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import android.os.Looper

/** 最も古い版と targetSdk の版で、画面とサービスを起動できることを確認する。 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29, 36])
class LaunchTest {
    @get:Rule
    val compose = createAndroidComposeRule<MainActivity>()

    @Test
    fun showsPairingScreenOnFirstLaunch() {
        compose.onNodeWithText("端末の登録").assertIsDisplayed()
    }

    /** サービスの開始より先に通話が終了した場合は、サービスも終了する。 */
    @Test
    fun stopsServiceWithoutCall() {
        val service = Robolectric.buildService(CallService::class.java, Intent()).create().startCommand(0, 1).get()
        assertNotNull(shadowOf(service).lastForegroundNotification)
        assertNotNull(service.getSystemService(NotificationManager::class.java).getNotificationChannel("call"))
        shadowOf(Looper.getMainLooper()).idle()
        assertTrue(shadowOf(service).isStoppedBySelf)
    }
}
