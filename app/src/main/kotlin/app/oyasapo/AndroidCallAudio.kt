package app.oyasapo

import android.content.Context
import android.database.ContentObserver
import android.media.AudioAttributes
import android.media.AudioDeviceInfo
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import app.oyasapo.call.CallAudio
import kotlin.math.roundToInt

/** 通話中の音声をスピーカーから出力し、通話音量を管理する。 */
class AndroidCallAudio(context: Context) : CallAudio {
    private val manager = context.getSystemService(AudioManager::class.java)
    private val resolver = context.contentResolver
    private val handler = Handler(Looper.getMainLooper())

    private val focusRequest = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
        .setAudioAttributes(
            AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                .build(),
        )
        .build()

    private var onVolumeChange: () -> Unit = {}
    private var reportedLevel = 0
    private var previousMode = AudioManager.MODE_NORMAL

    /** 通話の開始前の音量。調整する前は null。 */
    private var previousLevel: Int? = null

    private val maxLevel = manager.getStreamMaxVolume(STREAM)
    private val level: Int get() = manager.getStreamVolume(STREAM)

    override val volume: Int get() = (100.0 * level / maxLevel).roundToInt()

    /** 端末のボタンによる音量の変更を検知する。 */
    private val volumeObserver = object : ContentObserver(handler) {
        override fun onChange(selfChange: Boolean) {
            if (level == reportedLevel) return
            reportedLevel = level
            onVolumeChange()
        }
    }
    private val raiseVolume = Runnable {
        previousLevel = level
        val target = levelOf(START_VOLUME)
        if (level < target) manager.setStreamVolume(STREAM, target, 0)
        volumeObserver.onChange(true)
    }

    override fun start(onVolumeChange: () -> Unit) {
        this.onVolumeChange = onVolumeChange
        // 再生中の音楽や動画を一時停止する。
        manager.requestAudioFocus(focusRequest)
        previousMode = manager.mode
        manager.mode = AudioManager.MODE_IN_COMMUNICATION
        setSpeaker(true)
        reportedLevel = level
        resolver.registerContentObserver(Settings.System.CONTENT_URI, true, volumeObserver)
        // 通話音量は出力先ごとに保存されるため、スピーカーへの切り替えが完了した後に調整する。
        handler.postDelayed(raiseVolume, SPEAKER_SWITCH_DELAY)
    }

    override fun setVolume(percent: Int) {
        if (previousLevel == null) {
            // 開始時の調整より前に子が変更した場合は、子の指定を優先する。
            handler.removeCallbacks(raiseVolume)
            previousLevel = level
        }
        manager.setStreamVolume(STREAM, levelOf(percent), 0)
        reportedLevel = level
    }

    override fun stop() {
        handler.removeCallbacks(raiseVolume)
        resolver.unregisterContentObserver(volumeObserver)
        // 出力先を戻す前に、スピーカーの音量を復元する。
        previousLevel?.let { manager.setStreamVolume(STREAM, it, 0) }
        previousLevel = null
        setSpeaker(false)
        manager.mode = previousMode
        manager.abandonAudioFocusRequest(focusRequest)
    }

    private fun levelOf(percent: Int): Int =
        (maxLevel * percent / 100.0).roundToInt().coerceAtLeast(manager.getStreamMinVolume(STREAM))

    private fun setSpeaker(on: Boolean) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            val speaker = manager.availableCommunicationDevices
                .find { it.type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER }
            if (on && speaker != null) manager.setCommunicationDevice(speaker) else manager.clearCommunicationDevice()
        } else {
            @Suppress("DEPRECATION")
            manager.isSpeakerphoneOn = on
        }
    }

    private companion object {
        const val STREAM = AudioManager.STREAM_VOICE_CALL
        const val START_VOLUME = 70
        const val SPEAKER_SWITCH_DELAY = 500L
    }
}
