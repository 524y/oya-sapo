package app.oyasapo

import android.content.Context
import android.database.ContentObserver
import android.media.AudioAttributes
import android.media.AudioDeviceInfo
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.AudioRecordingConfiguration
import android.media.MediaRecorder
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import app.oyasapo.call.CallAudio
import kotlin.math.roundToInt

/**
 * 通話中の音声をスピーカーから出力し、通話音量と、通常の電話との切り替えを管理する。
 *
 * @param muteOutput 子の音声の出力を停止または再開する。
 */
class AndroidCallAudio(private val context: Context, private val muteOutput: (Boolean) -> Unit) : CallAudio {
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
        // 電話の終了を検知した直後は、電話がまだフォーカスを保持している場合がある。電話が解放した時点で、OS が付与する。
        .setAcceptsDelayedFocusGain(true)
        .setOnAudioFocusChangeListener({}, handler)
        .build()

    /** 通話していない間は null。停止した後に、停止する前の変更の通知が届く場合があるため、null の間は無視する。 */
    private var onChange: (() -> Unit)? = null
    private var reportedLevel = 0

    /** 通話の開始前の音量。調整する前は null。 */
    private var previousLevel: Int? = null

    private val maxLevel = manager.getStreamMaxVolume(STREAM)
    /** Android 8 には、最小の音量を取得する方法がない。OS は、通話音量の最小値を 1 としている。 */
    private val minLevel =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) manager.getStreamMinVolume(STREAM) else 1
    private val level: Int get() = manager.getStreamVolume(STREAM)

    override val volume: Int get() = (100.0 * level / maxLevel).roundToInt()

    override var inPhoneCall = false
        private set

    override var micSilenced = false
        private set

    /** 端末のボタンによる音量の変更を検知する。 */
    private val volumeObserver = object : ContentObserver(handler) {
        override fun onChange(selfChange: Boolean) {
            if (level == reportedLevel) return
            reportedLevel = level
            onChange?.invoke()
        }
    }
    private val raiseVolume = Runnable {
        previousLevel = level
        val target = levelOf(START_VOLUME)
        if (level < target) manager.setStreamVolume(STREAM, target, 0)
        volumeObserver.onChange(true)
    }

    /** 電話の通話中などに、OS がマイク入力を無音にしたことを検知する。Android 9 以前には、検知する方法がない。 */
    private val recordingCallback = object : AudioManager.AudioRecordingCallback() {
        override fun onRecordingConfigChanged(configs: List<AudioRecordingConfiguration>) {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return
            val onChange = onChange ?: return
            // ほかのアプリの録音も通知されるため、WebRTC が使用する入力元だけを対象とする。
            val silenced = configs.any {
                it.clientAudioSource == MediaRecorder.AudioSource.VOICE_COMMUNICATION && it.isClientSilenced
            }
            if (silenced == micSilenced) return
            micSilenced = silenced
            onChange()
        }
    }

    /** Android 12 以降で使用する。 */
    private var modeListener: AudioManager.OnModeChangedListener? = null

    /** Android 11 以前には、モードの変更の通知がない。 */
    private val checkMode = object : Runnable {
        override fun run() {
            handleMode()
            handler.postDelayed(this, MODE_INTERVAL)
        }
    }

    override fun start(onChange: () -> Unit) {
        this.onChange = onChange
        manager.registerAudioRecordingCallback(recordingCallback, handler)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            modeListener = AudioManager.OnModeChangedListener { handleMode() }
                .also { manager.addOnModeChangedListener(context.mainExecutor, it) }
        } else {
            handler.postDelayed(checkMode, MODE_INTERVAL)
        }
        inPhoneCall = manager.mode == AudioManager.MODE_IN_CALL
        muteOutput(inPhoneCall)
        if (!inPhoneCall) activate()
        reportedLevel = level
        resolver.registerContentObserver(Settings.System.CONTENT_URI, true, volumeObserver)
    }

    override fun setVolume(percent: Int) {
        if (inPhoneCall) return
        if (previousLevel == null) {
            // 開始時の調整より前に子が変更した場合は、子の指定を優先する。
            handler.removeCallbacks(raiseVolume)
            previousLevel = level
        }
        manager.setStreamVolume(STREAM, levelOf(percent), 0)
        reportedLevel = level
    }

    override fun stop() {
        onChange = null
        handler.removeCallbacks(raiseVolume)
        handler.removeCallbacks(checkMode)
        resolver.unregisterContentObserver(volumeObserver)
        manager.unregisterAudioRecordingCallback(recordingCallback)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            modeListener?.let(manager::removeOnModeChangedListener)
            modeListener = null
        }
        // 電話の通話中は、電話の出力先と音量を変更しないように、スピーカーの音量も復元しない。
        if (!inPhoneCall) {
            // 出力先を戻す前に、スピーカーの音量を復元する。
            previousLevel?.let { manager.setStreamVolume(STREAM, it, 0) }
            setSpeaker(false)
        }
        previousLevel = null
        manager.mode = AudioManager.MODE_NORMAL
        manager.abandonAudioFocusRequest(focusRequest)
        muteOutput(false)
        inPhoneCall = false
        micSilenced = false
    }

    /** 音声をアプリの通話用に切り替える。通話の開始時と、電話の終了時に呼び出す。 */
    private fun activate() {
        // 再生中の音楽や動画を一時停止する。
        manager.requestAudioFocus(focusRequest)
        manager.mode = AudioManager.MODE_IN_COMMUNICATION
        setSpeaker(true)
        // 通話音量は出力先ごとに保存されるため、スピーカーへの切り替えが完了した後に調整する。
        if (previousLevel == null) handler.postDelayed(raiseVolume, SPEAKER_SWITCH_DELAY)
    }

    private fun handleMode() {
        val onChange = onChange ?: return
        // アプリが設定する MODE_IN_COMMUNICATION と異なり、MODE_IN_CALL は通常の電話だけが使用する。
        val next = manager.mode == AudioManager.MODE_IN_CALL
        if (next == inPhoneCall) return
        inPhoneCall = next
        muteOutput(next)
        if (next) {
            handler.removeCallbacks(raiseVolume)
            // アプリの指定が残っていると、電話の音声もスピーカーから出力される場合がある。
            setSpeaker(false)
        } else {
            activate()
        }
        onChange()
    }

    private fun levelOf(percent: Int): Int =
        (maxLevel * percent / 100.0).roundToInt().coerceAtLeast(minLevel)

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
        const val MODE_INTERVAL = 1_000L
    }
}
