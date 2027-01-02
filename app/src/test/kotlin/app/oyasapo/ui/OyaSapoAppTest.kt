package app.oyasapo.ui

import android.os.Build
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
import androidx.compose.ui.test.hasScrollToNodeAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.longClick
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTextReplacement
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import app.oyasapo.call.PairingResult
import app.oyasapo.call.SessionState
import app.oyasapo.call.StopReason
import app.oyasapo.call.protocol.MissingItem
import app.oyasapo.call.protocol.ScreenReason
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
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
    private var missing by mutableStateOf(emptySet<MissingItem>())
    private var setupCompleted by mutableStateOf(true)
    private val opened = mutableListOf<MissingItem>()
    private var appInfoOpened = 0
    private val inCall = SessionState.InCall("太郎", connected = true, ScreenReason.REQUESTING)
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
                    missing = missing,
                    setupCompleted = setupCompleted,
                    onEnd = { ended++ },
                    onAllowMicrophone = { microphoneRequested++ },
                    onOpenSetting = { opened += it },
                    onOpenAppInfo = { appInfoOpened++ },
                    onSetupComplete = { setupCompleted = true },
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
        assertStatus("太郎さんとつないでいます", SessionState.InCall("太郎", connected = null, ScreenReason.NOT_STARTED))
        assertStatus("太郎さんとつながっています", inCall)
        assertStatus("太郎さんとつながっています。画面が見えています", inCall.copy(screenOffReason = null))
        for (reason in ScreenReason.entries - setOf(ScreenReason.NOT_STARTED, ScreenReason.REQUESTING)) {
            assertStatus("太郎さんとつながっています。画面は見えていません", inCall.copy(screenOffReason = reason))
        }
        assertStatus("太郎さんとつなぎ直しています", SessionState.InCall("太郎", connected = false, screenOffReason = null))
        assertStatus("終了しました", SessionState.Ending)
        assertStatus("終了しました。もう一度つなぐときは、アプリを開き直してください", SessionState.Ended)
        assertStatus("つながりが切れました。アプリを開き直してください", SessionState.Stopped(StopReason.REPLACED))
        assertStatus("この端末は登録されていません。ご家族に連絡してください", SessionState.Stopped(StopReason.REVOKED))
    }

    @Test
    fun endsCall() {
        state = inCall
        show()
        compose.onNodeWithText("終了").performClick()
        assertEquals(1, ended)
    }

    /** 横向きで文字サイズが2倍の場合も、「終了」を同じ高さで画面内に表示する。状態の文字は、収まらない部分をスクロールで表示する。 */
    @Test
    @Config(qualifiers = "w720dp-h360dp-xhdpi")
    fun showsEndButtonWithLargeText() {
        state = inCall.copy(peerName = "あ".repeat(40), screenOffReason = null)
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
        state = inCall
        show()
        longPress()
        compose.onNodeWithText("太郎さんとつながっています").assertIsDisplayed()
    }

    /** 設定を開いている間に通話が始まると、「終了」のある画面に戻る。 */
    @Test
    fun leavesSettingsWhenCallStarts() {
        show()
        longPress()
        state = inCall
        compose.onNodeWithText("終了").assertIsDisplayed()
    }

    /** ライセンスは設定から開き、閉じると設定に戻る。 */
    @Test
    fun showsLicenses() {
        show()
        longPress()
        compose.onNodeWithText("ライセンス").performScrollTo().performClick()
        compose.onNodeWithText("Copyright (c) 2026 KONISHI Yasuhiro").assertIsDisplayed()
        compose.onNode(hasScrollToNodeAction()).performScrollToNode(hasText("WebRTC"))
        compose.onNodeWithText("WebRTC").assertIsDisplayed()
        compose.onNodeWithText("閉じる").performClick()
        compose.onNodeWithText("端末名: 母のスマホ").assertIsDisplayed()
    }

    @Test
    fun asksForMicrophone() {
        missing = setOf(MissingItem.MICROPHONE)
        show()
        compose.onNodeWithText("声を届けるために、マイクの許可が必要です").assertIsDisplayed()
        compose.onNodeWithText("許可する").performClick()
        assertEquals(1, microphoneRequested)
    }

    // --- 初期設定の案内 ---

    /** 重要な順に1つずつ表示し、残りの項目を一覧に表示する。 */
    @Test
    fun guidesOneItemAtATime() {
        setupCompleted = false
        deviceName = null
        missing = MissingItem.entries.toSet()
        show()
        val titles = listOf("マイク", "通知", "他のアプリの上に重ねて表示", "使用していないときの制限の解除")
        MissingItem.entries.forEachIndexed { index, item ->
            compose.onNodeWithText(titles[index]).assertIsDisplayed()
            val list = titles.drop(index).joinToString("\n") { "・$it" }
            compose.onNodeWithText("残っている設定\n$list").performScrollTo().assertIsDisplayed()
            compose.onNodeWithText(if (index < 2) "許可する" else "設定画面を開く").performScrollTo().performClick()
            assertEquals(item, opened.last())
            missing = missing - item
        }
        compose.onNodeWithText("端末の登録").assertIsDisplayed()
        assertTrue(setupCompleted)
    }

    /** 制限の解除の案内に、Android のバージョンごとに異なるスイッチの名前を表示する。 */
    @Test
    fun showsUnusedAppSwitchNameOfEachVersion() {
        val switches = mapOf(
            Build.VERSION_CODES.R to "「アプリが使用されていない場合に権限を削除」",
            Build.VERSION_CODES.S to "「権限を削除して空き容量を増やす」",
            Build.VERSION_CODES.S_V2 to "「権限を削除して空き容量を増やす」",
            Build.VERSION_CODES.TIRAMISU to "「使用していない」で始まるスイッチ",
        )
        for ((sdk, name) in switches) {
            val description = RuntimeEnvironment.getApplication().getString(unusedAppDescription(sdk))
            assertTrue("API $sdk: $description", description.contains("\n3.${name}をオフにする\n"))
        }
    }

    /** マイク以外は後回しにでき、残りの項目は設定の画面から案内を開き直せる。 */
    @Test
    fun postponesItems() {
        setupCompleted = false
        missing = setOf(MissingItem.MICROPHONE, MissingItem.OVERLAY)
        show()
        compose.onNodeWithText("あとで設定する").assertDoesNotExist()
        missing = setOf(MissingItem.OVERLAY)
        compose.onNodeWithText("あとで設定する").performScrollTo().performClick()
        compose.onNodeWithText("太郎さんの準備を待っています").assertIsDisplayed()

        longPress()
        compose.onNodeWithText("残っている設定\n・他のアプリの上に重ねて表示").assertIsDisplayed()
        compose.onNodeWithText("残っている設定を行う").performClick()
        compose.onNodeWithText("はじめの設定").assertIsDisplayed()
        missing = emptySet()
        compose.onNodeWithText("太郎さんの準備を待っています").assertIsDisplayed()
    }

    /** 「制限付き設定」は Android 15 以降だけに案内する。 */
    @Test
    @Config(sdk = [26, 29, 36])
    fun explainsRestrictedSettings() {
        setupCompleted = false
        missing = setOf(MissingItem.OVERLAY)
        show()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.VANILLA_ICE_CREAM) {
            compose.onNodeWithText("制限付き設定を許可", substring = true).performScrollTo().assertIsDisplayed()
            compose.onNodeWithText("アプリ情報を開く").performScrollTo().performClick()
            assertEquals(1, appInfoOpened)
        } else {
            compose.onNodeWithText("制限付き設定を許可", substring = true).assertDoesNotExist()
        }
    }

    /** スイッチの場所と名前は、Android のバージョンによって異なる。 */
    @Test
    @Config(sdk = [26, 29, 36])
    fun explainsUnusedAppSwitch() {
        setupCompleted = false
        missing = setOf(MissingItem.UNUSED_APP_RESTRICTIONS)
        show()
        val location = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) "画面をいちばん下まで動かす" else "「権限」を押す"
        compose.onNodeWithText(location, substring = true).assertIsDisplayed()
    }

    /** 案内の途中でも、通話が始まると「終了」のある画面を表示する。 */
    @Test
    fun showsCallDuringSetup() {
        setupCompleted = false
        missing = setOf(MissingItem.OVERLAY)
        state = inCall
        show()
        compose.onNodeWithText("終了").assertIsDisplayed()
    }

    /** 文字サイズが2倍の場合も、スクロールするとすべての項目を操作できる。 */
    @Test
    fun setupWithLargeText() {
        setupCompleted = false
        missing = setOf(MissingItem.OVERLAY)
        show(fontScale = 2f)
        compose.onNodeWithText("あとで設定する").performScrollTo().assertIsDisplayed()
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

        pairingResult = PairingResult.Failure.NOT_SAVED
        compose.onNodeWithText("登録する").performClick()
        compose.onNodeWithText("登録の情報を、この端末に保存できませんでした。閲覧ページで新しいコードを発行して、もう一度登録してください。").assertIsDisplayed()
        compose.onNodeWithText("登録する").assertIsEnabled()
    }

    @Test
    fun addsViewerFromSettings() {
        show()
        longPress()
        compose.onNodeWithText("サポートする人を追加").performScrollTo().performClick()
        compose.onNodeWithText("ペアリングコード").performTextInput("12345678")
        compose.onNodeWithText("端末名(例: 母のスマホ)").assertDoesNotExist()
        compose.onNodeWithText("追加する").performClick()
        compose.onNodeWithText("太郎さんの準備を待っています").assertIsDisplayed()
        compose.runOnIdle { assertEquals(listOf("12345678" to "母のスマホ"), pairings) }
    }
}
