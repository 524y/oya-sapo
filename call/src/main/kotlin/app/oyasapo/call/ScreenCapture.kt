package app.oyasapo.call

/**
 * 端末の画面の取得。Android では、取得を始めるたびに、親が OS の確認画面で許可する必要がある。
 * すべて EventLoop のスレッドで呼び出す。
 */
interface ScreenCapture {
    /** 端末がロックされている場合は true。 */
    val locked: Boolean

    /** 通話の開始時に呼び出す。[stop] までの間、変化があるたびに onEvent を呼び出す。 */
    fun start(onEvent: (Event) -> Unit)

    /**
     * 確認画面を表示し、許可された場合は取得を開始する。
     * 確認画面がほかのアプリの背面に隠れている場合は、もう一度前面に表示する。
     */
    fun request()

    /** 取得を停止し、確認画面が表示されている場合は閉じる。 */
    fun stop()

    enum class Event {
        /** 許可され、画面の取得を開始した。 */
        STARTED,

        /** 確認画面で許可されなかった。 */
        DENIED,

        /** 取得していた画面が、端末の操作または画面のロックによって停止した。 */
        STOPPED,

        /** OS の制限などによって、確認画面の表示または取得の開始に失敗した。 */
        FAILED,

        /** 画面のロックが解除された。 */
        UNLOCKED,
    }
}
