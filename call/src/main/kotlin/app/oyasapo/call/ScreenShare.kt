package app.oyasapo.call

import app.oyasapo.call.protocol.ScreenReason

/** 1回の通話の画面共有の状態を管理する。 */
internal class ScreenShare(private val capture: ScreenCapture, private val onChange: () -> Unit) {
    /** 共有していない理由。共有中は null。 */
    var offReason: ScreenReason? = ScreenReason.NOT_STARTED
        private set

    init {
        capture.start(::handleEvent)
    }

    /** 共有していない場合に、確認画面を表示する。ロック中は、解除されるまで待つ。 */
    fun request() {
        when {
            offReason == null -> {}
            capture.locked -> change(ScreenReason.SCREEN_LOCKED)
            else -> showConsent()
        }
    }

    fun close() = capture.stop()

    private fun showConsent() {
        change(ScreenReason.REQUESTING)
        capture.request()
    }

    private fun handleEvent(event: ScreenCapture.Event) {
        when (event) {
            ScreenCapture.Event.STARTED -> change(null)
            // Android は停止の理由を通知しないため、ロックによる停止かどうかは端末の状態で判断する。
            ScreenCapture.Event.DENIED ->
                change(if (capture.locked) ScreenReason.SCREEN_LOCKED else ScreenReason.DENIED)
            ScreenCapture.Event.STOPPED ->
                change(if (capture.locked) ScreenReason.SCREEN_LOCKED else ScreenReason.STOPPED_BY_DEVICE)
            ScreenCapture.Event.FAILED -> change(ScreenReason.STOPPED_BY_SYSTEM)
            // 解除の通知の直後は locked が true のままの場合があるため、確認せずに表示する。
            ScreenCapture.Event.UNLOCKED -> if (offReason == ScreenReason.SCREEN_LOCKED) showConsent()
        }
    }

    private fun change(next: ScreenReason?) {
        if (offReason == next) return
        offReason = next
        onChange()
    }
}
