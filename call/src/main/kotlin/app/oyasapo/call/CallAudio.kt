package app.oyasapo.call

/**
 * 通話中の音声の出力先、音量、通常の電話との切り替え。EventLoop のスレッドで呼び出す。
 *
 * 通常の電話の通話中は、アプリの音声の送受信を停止し、電話の音声の出力先と音量を変更しない。
 * 電話が終了すると、アプリの音声通話に自動で切り替える。
 */
interface CallAudio {
    /** 現在の通話音量(%) */
    val volume: Int

    /** 通常の電話の通話中の場合は true。 */
    val inPhoneCall: Boolean

    /** OS がマイク入力を無音にしている場合は true。 */
    val micSilenced: Boolean

    /** 音声の設定を通話用に変更する。[stop] までの間、上記のいずれかの値が変わるたびに onChange を呼び出す。 */
    fun start(onChange: () -> Unit)

    /** 電話の通話中は、電話の音量を変更しないように無視する。 */
    fun setVolume(percent: Int)

    /** 音声の設定と音量を、通話の開始前の状態に戻す。 */
    fun stop()
}
