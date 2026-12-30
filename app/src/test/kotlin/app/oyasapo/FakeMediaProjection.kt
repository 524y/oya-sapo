package app.oyasapo

import android.content.Intent
import android.hardware.display.VirtualDisplay
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Handler
import android.view.Surface
import org.robolectric.annotation.Implementation
import org.robolectric.annotation.Implements
import org.robolectric.shadow.api.Shadow

/** 使用の順序と、Android のバージョンごとの作成の回数の制限を確認する MediaProjection */
@Implements(MediaProjection::class)
class FakeMediaProjection {
    private val callbacks = mutableListOf<MediaProjection.Callback>()
    val hasCallback: Boolean get() = callbacks.isNotEmpty()
    val displays = mutableListOf<FakeVirtualDisplay>()
    val display: FakeVirtualDisplay? get() = displays.lastOrNull()
    var stopped = false
        private set

    @Implementation
    fun registerCallback(callback: MediaProjection.Callback, @Suppress("UNUSED_PARAMETER") handler: Handler?) {
        callbacks += callback
    }

    @Implementation
    fun unregisterCallback(callback: MediaProjection.Callback) {
        callbacks -= callback
    }

    @Suppress("UNUSED_PARAMETER")
    @Implementation
    fun createVirtualDisplay(
        name: String, width: Int, height: Int, dpi: Int, flags: Int, surface: Surface?,
        callback: VirtualDisplay.Callback?, handler: Handler?,
    ): VirtualDisplay {
        check(hasCallback) { "コールバックを登録する前に VirtualDisplay を作成しました" }
        if (stopped) throw SecurityException("停止した MediaProjection を使用しました")
        if (display != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            throw SecurityException("VirtualDisplay を2回作成しました")
        }
        val display = Shadow.newInstanceOf(VirtualDisplay::class.java)
        displays += Shadow.extract<FakeVirtualDisplay>(display).also {
            it.sizes += width to height
            it.target = surface
        }
        return display
    }

    @Implementation
    fun stop() {
        stopped = true
    }

    /** 端末の操作、またはロックによる停止 */
    fun stopBySystem() = callbacks.toList().forEach { it.onStop() }
}

@Implements(VirtualDisplay::class)
class FakeVirtualDisplay {
    /** 作成時から設定された大きさ */
    val sizes = mutableListOf<Pair<Int, Int>>()
    var target: Surface? = null
    var released = false
        private set

    @Implementation
    fun resize(width: Int, height: Int, @Suppress("UNUSED_PARAMETER") dpi: Int) {
        sizes += width to height
    }

    @Implementation
    fun setSurface(surface: Surface?) {
        target = surface
    }

    @Implementation
    fun release() {
        released = true
    }
}

@Implements(MediaProjectionManager::class)
class FakeMediaProjectionManager {
    @Implementation
    fun getMediaProjection(@Suppress("UNUSED_PARAMETER") resultCode: Int, data: Intent): MediaProjection? {
        if (!used.add(data)) throw SecurityException("許可の結果を2回使用しました")
        if (unavailable) throw SecurityException("mediaProjection 型のサービスが実行されていません")
        return Shadow.newInstanceOf(MediaProjection::class.java).also { projections += Shadow.extract<FakeMediaProjection>(it) }
    }

    companion object {
        private val used = mutableSetOf<Intent>()
        val projections = mutableListOf<FakeMediaProjection>()
        var unavailable = false

        fun reset() {
            used.clear()
            projections.clear()
            unavailable = false
        }
    }
}
