package app.oyasapo.call

/** 通話中の音声の出力先と音量。EventLoop のスレッドで呼び出す。 */
interface CallAudio {
    /** 現在の通話音量(%) */
    val volume: Int

    /** 音声の設定を通話用に変更する。端末のボタンなどで音量が変わった場合は onVolumeChange を呼び出す。 */
    fun start(onVolumeChange: () -> Unit)

    fun setVolume(percent: Int)

    /** 音声の設定と音量を、通話の開始前の状態に戻す。 */
    fun stop()
}
