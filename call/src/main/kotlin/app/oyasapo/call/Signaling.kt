package app.oyasapo.call

import app.oyasapo.call.protocol.Author
import app.oyasapo.call.protocol.CLOSE_REPLACED
import app.oyasapo.call.protocol.CLOSE_REVOKED
import app.oyasapo.call.protocol.Message
import app.oyasapo.call.protocol.PING
import app.oyasapo.call.protocol.PONG
import app.oyasapo.call.protocol.ParseResult
import app.oyasapo.call.protocol.encodeMessage
import app.oyasapo.call.protocol.parseMessage
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import kotlin.random.Random

/** 自動で再接続する WebSocket。すべて EventLoop のスレッドで呼び出す。 */
internal class Signaling(
    private val loop: EventLoop,
    private val openWebSocket: (WebSocketListener) -> WebSocket,
    private val listener: Listener,
    private val log: (String) -> Unit,
) {
    interface Listener {
        fun onOpen()

        fun onMessage(message: Message)

        /** 切断された場合に呼び出す。opened は、接続に成功した後の切断かどうかを示す。 */
        fun onDown(opened: Boolean)

        /** 再接続しない理由で切断された場合に呼び出す。 */
        fun onStopped(reason: StopReason)
    }

    private var connection: Connection? = null
    private var attempts = 0
    private var retry: Timer? = null

    init {
        connect()
    }

    /** 接続中の場合だけ送信し、送信したかどうかを返す。 */
    fun send(message: Message): Boolean = connection?.send(encodeMessage(message)) ?: false

    /** 再接続を待っている場合に、待機時間を省略する。 */
    fun retryNow() {
        if (retry == null) return
        connect()
    }

    /** 端末の回線が切り替わった場合に、切り替え前の回線を使用する接続を破棄し、すぐに接続し直す。 */
    fun reconnect() {
        val old = release()
        old?.socket?.cancel()
        attempts = 0
        if (old?.opened == true) listener.onDown(opened = true)
        connect()
    }

    /** 送信済みのメッセージを送り終えてから接続を閉じる。 */
    fun close() {
        retry?.cancel()
        retry = null
        release()?.socket?.close(CLOSE_NORMAL, null)
    }

    private fun connect() {
        retry?.cancel()
        retry = null
        connection = Connection()
    }

    /** 以後、この接続からの通知を無視する。 */
    private fun release(): Connection? = connection.also {
        connection = null
        it?.stopTimers()
    }

    private fun handleDown(opened: Boolean) {
        release()
        val delay = (RETRY_DELAY shl attempts.coerceAtMost(MAX_BACKOFF)).coerceAtMost(MAX_RETRY_DELAY)
        attempts++
        retry = loop.schedule((delay * Random.nextDouble(0.75, 1.25)).toLong()) { connect() }
        listener.onDown(opened)
    }

    private fun handleStopped(reason: StopReason) {
        release()
        listener.onStopped(reason)
    }

    private inner class Connection : WebSocketListener() {
        val socket: WebSocket = openWebSocket(this)
        var opened = false
            private set
        private var pingTimer: Timer? = null
        private var watchdog: Timer? = startWatchdog(OPEN_TIMEOUT)

        fun send(text: String): Boolean = opened && socket.send(text)

        fun stopTimers() {
            pingTimer?.cancel()
            watchdog?.cancel()
        }

        /** すでに別の接続に切り替えた場合は、古い接続からの通知を無視する。 */
        private fun onLoop(action: () -> Unit) = loop.post { if (connection === this) action() }

        override fun onOpen(webSocket: WebSocket, response: Response) = onLoop {
            log("WebSocket を接続しました")
            opened = true
            attempts = 0
            watchdog?.cancel()
            schedulePing()
            listener.onOpen()
        }

        override fun onMessage(webSocket: WebSocket, text: String) = onLoop {
            watchdog?.cancel()
            if (text == PONG) return@onLoop
            when (val result = parseMessage(text, INCOMING)) {
                is ParseResult.Success -> listener.onMessage(result.message)
                // 新しい版のサーバーが追加したメッセージは無視する。
                is ParseResult.Failure -> log("受信したメッセージを無視しました: ${result.detail}")
            }
        }

        override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
            webSocket.close(CLOSE_NORMAL, null)
            onLoop {
                log("WebSocket が閉じられました: $code")
                when (code) {
                    CLOSE_REPLACED -> handleStopped(StopReason.REPLACED)
                    CLOSE_REVOKED -> handleStopped(StopReason.REVOKED)
                    else -> handleDown(opened)
                }
            }
        }

        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
            val status = response?.code
            onLoop {
                log("WebSocket の接続に失敗しました: ${status ?: t.javaClass.simpleName}")
                // 切断中に登録が解除された場合は、接続の要求が 401 で拒否される。
                if (status == UNAUTHORIZED) handleStopped(StopReason.REVOKED) else handleDown(opened)
            }
        }

        private fun schedulePing() {
            pingTimer = loop.schedule(PING_INTERVAL) {
                socket.send(PING)
                watchdog?.cancel()
                watchdog = startWatchdog(PONG_TIMEOUT)
                schedulePing()
            }
        }

        private fun startWatchdog(timeout: Long) = loop.schedule(timeout) {
            log("WebSocket の応答がありません")
            socket.cancel()
            handleDown(opened)
        }
    }

    private companion object {
        val INCOMING = setOf(Author.SERVER, Author.VIEWER)
        const val PING_INTERVAL = 30_000L
        const val PONG_TIMEOUT = 10_000L
        const val OPEN_TIMEOUT = 15_000L
        const val RETRY_DELAY = 500L
        const val MAX_BACKOFF = 5
        const val MAX_RETRY_DELAY = 10_000L
        const val CLOSE_NORMAL = 1000
        const val UNAUTHORIZED = 401
    }
}
