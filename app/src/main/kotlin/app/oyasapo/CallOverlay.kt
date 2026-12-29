package app.oyasapo

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.PixelFormat
import android.provider.Settings
import android.util.Log
import android.view.Gravity
import android.view.LayoutInflater
import android.view.View
import android.view.WindowManager
import android.view.WindowManager.LayoutParams
import android.widget.Button
import android.widget.TextView

/**
 * アプリが背面にある間、画面端に相手の名前と「終了」ボタンを表示する。
 *
 * 「他のアプリの上に重ねて表示」の許可がない場合は表示しない。その場合は、通知の「終了」を使用する。
 */
class CallOverlay(private val context: Context, private val onEnd: () -> Unit) {
    private val windows = context.getSystemService(WindowManager::class.java)
    private var view: View? = null
    private var peerName: String? = null

    /** @param peerName 相手の名前。null の場合は非表示にする。 */
    fun update(peerName: String?) {
        val next = peerName?.takeIf { Settings.canDrawOverlays(context) }
        if (next == this.peerName) return
        hide()
        if (next != null) show(next)
    }

    /** 画面の向きや文字サイズが変わった場合に、表示し直す。 */
    fun refresh() {
        val name = peerName ?: return
        hide()
        show(name)
    }

    @SuppressLint("InflateParams") // ウィンドウに直接追加するため、親の View はない。
    private fun show(name: String) {
        val next = LayoutInflater.from(context).inflate(R.layout.call_overlay, null)
        next.findViewById<TextView>(R.id.peer_name).text = context.getString(R.string.viewer_name, name)
        next.findViewById<Button>(R.id.end_call).setOnClickListener { onEnd() }
        try {
            windows.addView(next, layoutParams())
        } catch (error: RuntimeException) {
            Log.w(TAG, "「終了」ボタンを表示できませんでした: ${error.javaClass.simpleName}")
            return
        }
        view = next
        peerName = name
    }

    private fun hide() {
        view?.let(windows::removeView)
        view = null
        peerName = null
    }

    /**
     * 右端の、上から4分の1の位置に表示する。ステータスバー、画面上部の検索欄や戻るボタン、画面の下側にある
     * キーボードとナビゲーションバー、親指で操作する範囲のいずれとも重なりにくい。
     */
    private fun layoutParams() = LayoutParams(
        LayoutParams.WRAP_CONTENT,
        LayoutParams.WRAP_CONTENT,
        LayoutParams.TYPE_APPLICATION_OVERLAY,
        // ボタンの外側の操作とキー入力は、背後のアプリに渡す。
        LayoutParams.FLAG_NOT_FOCUSABLE or LayoutParams.FLAG_NOT_TOUCH_MODAL,
        PixelFormat.TRANSLUCENT,
    ).apply {
        gravity = Gravity.TOP or Gravity.END
        verticalMargin = 0.25f
        title = "oya-sapo"
    }
}
