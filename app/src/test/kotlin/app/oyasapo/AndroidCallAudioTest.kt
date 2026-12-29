package app.oyasapo

import android.app.Application
import android.content.Context
import android.media.AudioDeviceInfo
import android.media.AudioManager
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
import java.time.Duration

/** AudioManager に対する操作を確認する。実際の音量と出力先は、実機で確認する。 */
@RunWith(RobolectricTestRunner::class)
@Config(application = Application::class, sdk = [29, 36])
class AndroidCallAudioTest {
    private val context = ApplicationProvider.getApplicationContext<Context>()
    private val manager = context.getSystemService(AudioManager::class.java)
    private val audio = AndroidCallAudio(context)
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

    /** Android 11 以前 */
    @Test
    @Config(sdk = [29])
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
