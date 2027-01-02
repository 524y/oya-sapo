package app.oyasapo

import android.app.Application
import android.content.Context
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.media.MediaRecorder
import android.os.Build
import android.os.Looper
import android.provider.Settings
import androidx.test.core.app.ApplicationProvider
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.AudioDeviceInfoBuilder
import org.robolectric.util.ReflectionHelpers
import java.time.Duration

/** AudioManager に対する操作を確認する。実際の音量と出力先は、実機で確認する。 */
@RunWith(RobolectricTestRunner::class)
@Config(application = Application::class, sdk = [26, 28, 29, 36])
class AndroidCallAudioTest {
    private val context = ApplicationProvider.getApplicationContext<Context>()
    private val manager = context.getSystemService(AudioManager::class.java)
    private var muted = false
    private val audio = AndroidCallAudio(context) { muted = it }
    private var changes = 0

    private var level: Int
        get() = manager.getStreamVolume(AudioManager.STREAM_VOICE_CALL)
        set(value) = manager.setStreamVolume(AudioManager.STREAM_VOICE_CALL, value, 0)
    private val max = manager.getStreamMaxVolume(AudioManager.STREAM_VOICE_CALL)
    private val seventyPercent = Math.round(max * 0.7).toInt()

    @Before
    fun setLowVolume() {
        level = 1
    }

    private fun start() {
        audio.start { changes++ }
        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(1))
    }

    @Test
    fun raisesLowVolumeAndRestoresIt() {
        start()
        assertEquals(seventyPercent, level)
        assertEquals("調整後の音量を通知する", 1, changes)
        audio.stop()
        assertEquals(1, level)
    }

    @Test
    fun keepsHighVolume() {
        level = max
        start()
        assertEquals(max, level)
        assertEquals(100, audio.volume)
        assertEquals(0, changes)
    }

    @Test
    fun changesVolumeByViewer() {
        start()
        audio.setVolume(100)
        assertEquals(max, level)
        assertEquals(100, audio.volume)
        audio.stop()
        assertEquals("通話の開始前の音量に戻す", 1, level)
    }

    /** 開始時の調整より前に子が変更した場合は、子の指定を維持する。 */
    @Test
    fun keepsVolumeChangedBeforeAdjustment() {
        audio.start { changes++ }
        audio.setVolume(50)
        val requested = level
        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(1))
        assertEquals(requested, level)
        audio.stop()
        assertEquals(1, level)
    }

    @Test
    fun reportsVolumeKeys() {
        start()
        changes = 0
        level = max
        notifySettings()
        assertEquals(1, changes)
        notifySettings()
        assertEquals("音量が変わっていない場合は通知しない", 1, changes)

        audio.stop()
        level = 2
        notifySettings()
        assertEquals(1, changes)
    }

    private fun notifySettings() {
        context.contentResolver.notifyChange(Settings.System.CONTENT_URI, null)
        shadowOf(Looper.getMainLooper()).idle()
    }

    @Test
    fun restoresVolumeWhenEndedImmediately() {
        audio.start { changes++ }
        audio.stop()
        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(1))
        assertEquals(1, level)
        assertEquals(AudioManager.MODE_NORMAL, manager.mode)
    }

    // --- 通常の電話との関係 ---

    private fun idle(seconds: Long = 1) = shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(seconds))

    /** 電話のアプリによるモードの変更 */
    private fun changeMode(mode: Int) {
        manager.mode = mode
        idle()
    }

    private val speakerOn: Boolean
        @Suppress("DEPRECATION")
        get() = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) manager.communicationDevice != null
        else manager.isSpeakerphoneOn

    private fun addSpeaker() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return
        shadowOf(manager).setAvailableCommunicationDevices(
            listOf(AudioDeviceInfoBuilder.newBuilder().setType(AudioDeviceInfo.TYPE_BUILTIN_SPEAKER).build()),
        )
    }

    /** 電話の通話中に始めた場合は、電話が終了するまで、電話の音声の設定を変更しない。 */
    @Test
    fun switchesFromPhoneCall() {
        addSpeaker()
        manager.mode = AudioManager.MODE_IN_CALL
        start()
        assertTrue(audio.inPhoneCall)
        assertTrue(muted)
        audio.setVolume(100)
        assertEquals("電話の音量を変更しない", 1, level)
        assertEquals(AudioManager.MODE_IN_CALL, manager.mode)
        assertFalse(speakerOn)
        assertNull(shadowOf(manager).lastAudioFocusRequest)

        changes = 0
        changeMode(AudioManager.MODE_NORMAL)
        idle()
        assertFalse(audio.inPhoneCall)
        assertFalse(muted)
        assertEquals(AudioManager.MODE_IN_COMMUNICATION, manager.mode)
        assertTrue(speakerOn)
        assertEquals(seventyPercent, level)
        assertEquals("電話の終了と、調整後の音量を通知する", 2, changes)

        audio.stop()
        assertEquals(1, level)
        assertEquals(AudioManager.MODE_NORMAL, manager.mode)
        assertFalse(speakerOn)
    }

    @Test
    fun returnsAfterIncomingPhoneCall() {
        addSpeaker()
        start()
        audio.setVolume(50)
        val requested = level
        changes = 0
        changeMode(AudioManager.MODE_RINGTONE)
        assertFalse("着信中は、応答するまで切り替えない", audio.inPhoneCall)
        changeMode(AudioManager.MODE_IN_CALL)
        assertTrue(audio.inPhoneCall)
        assertTrue(muted)
        assertFalse("電話の音声をスピーカーから出力しない", speakerOn)
        assertEquals(1, changes)

        // Android は、電話の終了後に、アプリが設定したモードを復元する。
        changeMode(AudioManager.MODE_IN_COMMUNICATION)
        assertFalse(audio.inPhoneCall)
        assertFalse(muted)
        assertTrue(speakerOn)
        assertEquals("子が変更した音量を維持する", requested, level)
        audio.stop()
        assertEquals("アプリが設定したモードを残さない", AudioManager.MODE_NORMAL, manager.mode)
        assertEquals(1, level)
    }

    /** アプリの通話が電話より先に終了した場合は、電話の音量を変更しない。 */
    @Test
    fun stopsDuringPhoneCall() {
        addSpeaker()
        start()
        changeMode(AudioManager.MODE_IN_CALL)
        level = 3
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
            // 親が、電話の画面でスピーカーに切り替えた。
            @Suppress("DEPRECATION")
            manager.isSpeakerphoneOn = true
        }
        val speaker = speakerOn
        audio.stop()
        assertEquals(3, level)
        assertEquals(speaker, speakerOn)
        assertFalse(muted)

        changes = 0
        changeMode(AudioManager.MODE_NORMAL)
        assertEquals("停止後は通知しない", 0, changes)
        assertEquals(AudioManager.MODE_NORMAL, manager.mode)
    }

    /** 電話の開始の通知が、アプリの通話の終了より後に届いた場合も、次の通話で子の声を出力する。 */
    @Test
    fun ignoresModeChangeAfterStop() {
        addSpeaker()
        start()
        manager.mode = AudioManager.MODE_IN_CALL
        audio.stop()
        // 実際の端末では、アプリが MODE_NORMAL を設定しても、電話の通話中のモードを維持する。
        changeMode(AudioManager.MODE_IN_CALL)
        assertFalse(audio.inPhoneCall)
        assertFalse(muted)
        changeMode(AudioManager.MODE_NORMAL)
        start()
        assertFalse(audio.inPhoneCall)
        assertFalse(muted)
        assertTrue(speakerOn)
    }

    /** 電話の終了を検知した時点で電話がフォーカスを保持している場合は、解放された時点で OS が付与する。 */
    @Test
    fun acceptsDelayedFocus() {
        start()
        assertTrue(shadowOf(manager).lastAudioFocusRequest.audioFocusRequest.acceptsDelayedFocusGain())
    }

    /** Android 10 以降 */
    @Test
    @Config(sdk = [29, 36])
    fun reportsSilencedMicrophone() {
        start()
        changes = 0
        record(MediaRecorder.AudioSource.VOICE_COMMUNICATION to false)
        assertFalse(audio.micSilenced)
        record(MediaRecorder.AudioSource.VOICE_COMMUNICATION to true)
        assertTrue(audio.micSilenced)
        assertEquals(1, changes)
        record(MediaRecorder.AudioSource.VOICE_COMMUNICATION to false)
        assertFalse(audio.micSilenced)
        assertEquals(2, changes)
        record(MediaRecorder.AudioSource.VOICE_COMMUNICATION to false, MediaRecorder.AudioSource.MIC to true)
        assertFalse("ほかのアプリの録音は対象にしない", audio.micSilenced)

        audio.stop()
        record(MediaRecorder.AudioSource.VOICE_COMMUNICATION to true)
        assertFalse(audio.micSilenced)
        assertEquals(2, changes)
    }

    /** @param recordings 端末で実行中の録音の、入力元と、OS が無音にしているかどうか */
    private fun record(vararg recordings: Pair<Int, Boolean>) {
        val shadow = shadowOf(manager)
        shadow.setActiveRecordingConfigurations(
            recordings.map { (source, silenced) ->
                shadow.createActiveRecordingConfiguration(1, source, "").also {
                    ReflectionHelpers.setField(it, "mClientSilenced", silenced)
                }
            },
            true,
        )
        idle(0)
    }

    /** Android 11 以前 */
    @Test
    @Config(sdk = [26, 29])
    @Suppress("DEPRECATION")
    fun usesSpeakerOnOldVersions() {
        start()
        assertEquals(AudioManager.MODE_IN_COMMUNICATION, manager.mode)
        assertTrue(manager.isSpeakerphoneOn)
        audio.stop()
        assertEquals(AudioManager.MODE_NORMAL, manager.mode)
        assertFalse(manager.isSpeakerphoneOn)
    }

    /** Android 12 以降 */
    @Test
    @Config(sdk = [36])
    fun usesSpeakerOnNewVersions() {
        fun device(type: Int) = AudioDeviceInfoBuilder.newBuilder().setType(type).build()
        shadowOf(manager).setAvailableCommunicationDevices(
            listOf(device(AudioDeviceInfo.TYPE_BUILTIN_EARPIECE), device(AudioDeviceInfo.TYPE_BUILTIN_SPEAKER)),
        )
        start()
        assertEquals(AudioManager.MODE_IN_COMMUNICATION, manager.mode)
        assertEquals(AudioDeviceInfo.TYPE_BUILTIN_SPEAKER, manager.communicationDevice?.type)
        audio.stop()
        assertEquals(AudioManager.MODE_NORMAL, manager.mode)
        assertNull(manager.communicationDevice)
    }
}
