package app.oyasapo.ui

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertHeightIsAtLeast
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.longClick
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTextReplacement
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import app.oyasapo.call.PairingResult
import app.oyasapo.call.SessionState
import app.oyasapo.call.StopReason
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** AQUOS sense4 に近い画面の大きさと、実際の文字の大きさで確認する。 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w360dp-h720dp-xhdpi")
class OyaSapoAppTest {
    @get:Rule
    val compose = createComposeRule()

    private var deviceName by mutableStateOf<String?>("母のスマホ")
    private var state by mutableStateOf<SessionState>(SessionState.Waiting("太郎", busy = false))
    private var microphoneMissing by mutableStateOf(false)
    private var ended = 0
    private var microphoneRequested = 0
    private val pairings = mutableListOf<Pair<String, String>>()
    private var pairingResult: PairingResult.Failure? = null

    private fun show(fontScale: Float = 1f) = compose.setContent {
        CompositionLocalProvider(LocalDensity provides Density(LocalDensity.current.density, fontScale)) {
            OyaSapoTheme {
                OyaSapoApp(
                    deviceName = deviceName,
                    state = state,
                    microphoneMissing = microphoneMissing,
                    onEnd = { ended++ },
                    onAllowMicrophone = { microphoneRequested++ },
                    onPair = { code, name ->
                        pairings += code to name
                        pairingResult
                    },
                )
            }
        }
    }

    private fun assertStatus(expected: String, state: SessionState) {
        this.state = state
        compose.onNodeWithText(expected).assertIsDisplayed()
    }

    private fun longPress() = compose.onRoot().performTouchInput { longClick() }

    /** 待機中の画面には、ボタンを表示しない。 */
    @Test
    fun showsOnlyStatusWhileWaiting() {
        show()
        compose.onNodeWithText("太郎さんの準備を待っています").assertIsDisplayed()
        compose.onAllNodes(hasClickAction()).assertCountEquals(0)
    }

    @Test
    fun showsStatus() {
        show()
        assertStatus("つないでいます", SessionState.Connecting)
        assertStatus("インターネットにつながっていません", SessionState.Offline)
        assertStatus("ご家族の準備を待っています", SessionState.Waiting(null, busy = false))
        assertStatus("ほかの端末で使っています。終わるまで、このままお待ちください", SessionState.Waiting("太郎", busy = true))
        assertStatus("太郎さんとつないでいます", SessionState.Starting("太郎"))
        assertStatus("太郎さんとつないでいます", SessionState.InCall("太郎", connected = null))
        assertStatus("太郎さんとつながっています", SessionState.InCall("太郎", connected = true))
        assertStatus("太郎さんとつなぎ直しています", SessionState.InCall("太郎", connected = false))
        assertStatus("終了しました", SessionState.Ending)
        assertStatus("つながりが切れました。アプリを開き直してください", SessionState.Stopped(StopReason.REPLACED))
        assertStatus("この端末は登録されていません。ご家族に連絡してください", SessionState.Stopped(StopReason.REVOKED))
    }

    @Test
    fun endsCall() {
        state = SessionState.InCall("太郎", connected = true)
        show()
        compose.onNodeWithText("終了").performClick()
        assertEquals(1, ended)
    }

    /** 横向きで文字サイズが2倍の場合も、「終了」を同じ高さで画面内に表示する。状態の文字は、収まらない部分をスクロールで表示する。 */
    @Test
    @Config(qualifiers = "w720dp-h360dp-xhdpi")
    fun showsEndButtonWithLargeText() {
        state = SessionState.InCall("あ".repeat(40), connected = true)
        show(fontScale = 2f)
        compose.onNodeWithText("終了").assertIsDisplayed().assertHeightIsAtLeast(88.dp)
    }

    @Test
    fun opensSettingsByLongPress() {
        show()
        compose.onRoot().performClick()
        compose.onNodeWithText("太郎さんの準備を待っています").assertIsDisplayed()

        longPress()
        compose.onNodeWithText("端末名: 母のスマホ").assertIsDisplayed()
        compose.onNodeWithText("閉じる").performClick()
        compose.onNodeWithText("太郎さんの準備を待っています").assertIsDisplayed()
    }

    /** 状態の文字の上で長押しした場合も、設定を開く。 */
    @Test
    fun opensSettingsByLongPressOnText() {
        show()
        compose.onNodeWithText("太郎さんの準備を待っています").performTouchInput { longClick() }
        compose.onNodeWithText("端末名: 母のスマホ").assertIsDisplayed()
    }

    @Test
    fun doesNotOpenSettingsDuringCall() {
        state = SessionState.InCall("太郎", connected = true)
        show()
        longPress()
        compose.onNodeWithText("太郎さんとつながっています").assertIsDisplayed()
    }

    /** 設定を開いている間に通話が始まると、「終了」のある画面に戻る。 */
    @Test
    fun leavesSettingsWhenCallStarts() {
        show()
        longPress()
        state = SessionState.InCall("太郎", connected = true)
        compose.onNodeWithText("終了").assertIsDisplayed()
    }

    @Test
    fun asksForMicrophone() {
        microphoneMissing = true
        show()
        compose.onNodeWithText("声を届けるために、マイクの許可が必要です").assertIsDisplayed()
        compose.onNodeWithText("許可する").performClick()
        assertEquals(1, microphoneRequested)
    }

    @Test
    fun pairs() {
        deviceName = null
        show()
        compose.onNodeWithText("登録する").assertIsNotEnabled()
        compose.onNodeWithText("ペアリングコード").performTextInput("1234567")
        compose.onNodeWithText("端末名(例: 母のスマホ)").performTextInput("父のスマホ")
        compose.onNodeWithText("登録する").assertIsNotEnabled()
        // 全角の数字と空白も受け付ける。
        compose.onNodeWithText("ペアリングコード").performTextReplacement("１２３４ ５６７８")
        compose.onNodeWithText("登録する").assertIsEnabled().performClick()
        compose.runOnIdle { assertEquals(listOf("１２３４ ５６７８" to "父のスマホ"), pairings) }
    }

    @Test
    fun showsPairingFailure() {
        deviceName = null
        pairingResult = PairingResult.Failure.INVALID_CODE
        show()
        compose.onNodeWithText("ペアリングコード").performTextInput("12345678")
        compose.onNodeWithText("端末名(例: 母のスマホ)").performTextInput("父のスマホ")
        compose.onNodeWithText("登録する").performClick()
        compose.onNodeWithText("コードが正しくないか、期限が切れています。閲覧ページで新しいコードを発行して、入力し直してください。").assertIsDisplayed()
        compose.onNodeWithText("登録する").assertIsEnabled()
    }

    @Test
    fun pairsAgainFromSettings() {
        show()
        longPress()
        compose.onNodeWithText("登録し直す").performClick()
        compose.onNodeWithText("ペアリングコード").performTextInput("12345678")
        compose.onNodeWithText("端末名(例: 母のスマホ)").performTextInput("父のスマホ")
        compose.onNodeWithText("登録する").performClick()
        compose.onNodeWithText("太郎さんの準備を待っています").assertIsDisplayed()
    }
}
