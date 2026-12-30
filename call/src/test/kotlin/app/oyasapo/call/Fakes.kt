package app.oyasapo.call

import app.oyasapo.call.protocol.Author
import app.oyasapo.call.protocol.CallEnded
import app.oyasapo.call.protocol.CallStarted
import app.oyasapo.call.protocol.EndReason
import app.oyasapo.call.protocol.IceCandidate
import app.oyasapo.call.protocol.IceServer
import app.oyasapo.call.protocol.Message
import app.oyasapo.call.protocol.PING
import app.oyasapo.call.protocol.ParseResult
import app.oyasapo.call.protocol.ViewerPresence
import app.oyasapo.call.protocol.encodeMessage
import app.oyasapo.call.protocol.parseMessage
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import java.io.IOException

/** 仮想の時刻で処理を実行する。 */
class FakeEventLoop : EventLoop {
    private class Entry(val at: Long, val task: () -> Unit)

    private val entries = mutableListOf<Entry>()
    private var now = 0L

    override fun schedule(delayMillis: Long, task: () -> Unit): Timer {
        val entry = Entry(now + delayMillis, task)
        entries += entry
        return Timer { entries -= entry }
    }

    /** 時刻を進めて、期限に達した処理を登録した順に実行する。 */
    fun advance(millis: Long = 0) {
        val end = now + millis
        while (true) {
            val next = entries.filter { it.at <= end }.minByOrNull { it.at } ?: break
            entries -= next
            now = next.at
            next.task()
        }
        now = end
    }

    val hasPendingTasks: Boolean get() = entries.isNotEmpty()
}

/** サーバー側から操作できる WebSocket */
class FakeSocket(private val loop: FakeEventLoop, private val listener: WebSocketListener) : WebSocket {
    private val request = Request.Builder().url("http://localhost/").build()
    private val received = mutableListOf<Message>()
    private var open = false

    var pings = 0
        private set
    var closeCode: Int? = null
        private set
    var cancelled = false
        private set

    // --- サーバーの操作 ---

    fun accept() {
        open = true
        listener.onOpen(this, response(101))
        loop.advance()
    }

    fun deliver(message: Message) = deliver(encodeMessage(message))

    fun deliver(text: String) {
        listener.onMessage(this, text)
        loop.advance()
    }

    fun closeByServer(code: Int) {
        open = false
        listener.onClosing(this, code, "")
        loop.advance()
    }

    /** 回線の切断、または接続の拒否 */
    fun fail(status: Int? = null) {
        open = false
        listener.onFailure(this, IOException(), status?.let(::response))
        loop.advance()
    }

    /** 前回の呼び出しより後に受信したメッセージ */
    fun take(): List<Message> = received.toList().also { received.clear() }

    // --- アプリの操作 ---

    override fun send(text: String): Boolean {
        if (!open || closeCode != null || cancelled) return false
        if (text == PING) pings++ else received += (parseMessage(text, setOf(Author.DEVICE)) as ParseResult.Success).message
        return true
    }

    override fun close(code: Int, reason: String?): Boolean {
        closeCode = code
        return true
    }

    override fun cancel() {
        cancelled = true
    }

    override fun request() = request
    override fun queueSize() = 0L
    override fun send(bytes: ByteString) = throw UnsupportedOperationException()

    private fun response(code: Int) =
        Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(code).message("").build()
}

class FakeRtc(val iceServers: List<IceServer>, private val listener: RtcConnection.Listener) : RtcConnection {
    val offers = mutableListOf<Boolean>()
    val answers = mutableListOf<String>()
    val candidates = mutableListOf<IceCandidate>()
    var screenEnabled = false
        private set
    var closed = false
        private set

    override var localSdp: String? = null

    override fun createOffer(iceRestart: Boolean) {
        offers += iceRestart
        localSdp = "offer-${offers.size}"
        listener.onOfferReady()
    }

    override fun setAnswer(sdp: String) {
        answers += sdp
    }

    override fun addCandidate(candidate: IceCandidate) {
        check(answers.isNotEmpty()) { "answer を適用する前に candidate を追加しました" }
        candidates += candidate
    }

    override fun setScreenEnabled(enabled: Boolean) {
        check(!closed) { "接続を終了した後に映像を変更しました" }
        screenEnabled = enabled
    }

    override fun close() {
        closed = true
    }

    fun changeState(state: RtcConnection.State) = listener.onStateChange(state)
    fun gather(candidate: IceCandidate?) = listener.onCandidate(candidate)
}

class FakeAudio : CallAudio {
    private var onChange: (() -> Unit)? = null
    val active: Boolean get() = onChange != null

    override var volume = 70
        private set
    override var inPhoneCall = false
        private set
    override var micSilenced = false
        private set

    override fun start(onChange: () -> Unit) {
        check(!active) { "音声が二重に開始されました" }
        this.onChange = onChange
    }

    override fun setVolume(percent: Int) {
        volume = percent
    }

    override fun stop() {
        check(active) { "開始していない音声を停止しました" }
        onChange = null
    }

    fun pressVolumeKey(percent: Int) {
        volume = percent
        onChange?.invoke()
    }

    /** 電話の通話の開始または終了。OS は、電話の通話中にアプリのマイク入力を無音にする。 */
    fun setPhoneCall(active: Boolean) {
        inPhoneCall = active
        onChange?.invoke()
        micSilenced = active
        onChange?.invoke()
    }
}

/** 親の操作と OS の動作を再現できる、端末の画面の取得 */
class FakeScreen : ScreenCapture {
    private var onEvent: ((ScreenCapture.Event) -> Unit)? = null
    val active: Boolean get() = onEvent != null
    var consentVisible = false
        private set
    var capturing = false
        private set

    /** 確認画面を表示した、または前面に表示し直した回数 */
    var requests = 0
        private set

    override var locked = false

    override fun start(onEvent: (ScreenCapture.Event) -> Unit) {
        check(!active) { "画面の取得が二重に開始されました" }
        this.onEvent = onEvent
    }

    override fun request() {
        check(active && !capturing)
        requests++
        consentVisible = true
    }

    override fun stop() {
        check(active) { "開始していない画面の取得を停止しました" }
        onEvent = null
        consentVisible = false
        capturing = false
    }

    // --- 親の操作と OS の動作 ---

    fun allow() = answer(ScreenCapture.Event.STARTED)
    fun deny() = answer(ScreenCapture.Event.DENIED)
    fun failToStart() = answer(ScreenCapture.Event.FAILED)

    private fun answer(event: ScreenCapture.Event) {
        check(consentVisible) { "確認画面が表示されていません" }
        consentVisible = false
        capturing = event == ScreenCapture.Event.STARTED
        emit(event)
    }

    /** 親がステータスバーなどから停止した。 */
    fun stopByUser() {
        check(capturing)
        capturing = false
        emit(ScreenCapture.Event.STOPPED)
    }

    /** @param stopsCapture Android 15 QPR1 以降では、ロックすると取得が停止する。 */
    fun lock(stopsCapture: Boolean = true) {
        locked = true
        if (stopsCapture && capturing) stopByUser()
    }

    fun unlock() {
        locked = false
        emit(ScreenCapture.Event.UNLOCKED)
    }

    private fun emit(event: ScreenCapture.Event) {
        onEvent?.invoke(event)
    }
}

/** 1台の親の端末。[relaunch] でアプリのプロセスの再起動を再現する。 */
class Phone {
    var loop = FakeEventLoop()
        private set
    val sockets = mutableListOf<FakeSocket>()
    val rtcs = mutableListOf<FakeRtc>()
    var audio = FakeAudio()
        private set
    var screen = FakeScreen()
        private set
    var states = mutableListOf<SessionState>()
        private set
    var session = newSession()
        private set

    val socket get() = sockets.last()
    val rtc get() = rtcs.last()
    val state get() = session.state

    private fun newSession(loop: FakeEventLoop = this.loop) = CallSession(
        loop = loop,
        openWebSocket = { listener -> FakeSocket(loop, listener).also { sockets += it } },
        rtcFactory = { servers, listener -> FakeRtc(servers, listener).also { rtcs += it } },
        audio = audio,
        screenCapture = screen,
        log = {},
        onStateChange = { states += it },
    )

    /** プロセスが終了し、通話の情報を失った状態でアプリを開き直す。前のプロセスの接続は、サーバーに通知されずに残る。 */
    fun relaunch() {
        loop = FakeEventLoop()
        audio = FakeAudio()
        screen = FakeScreen()
        states = mutableListOf()
        session = newSession()
        open()
    }

    fun open() {
        session.setVisible(true)
        loop.advance()
    }

    /** アプリを開いて接続し、子の状態を受信するまで進める。 */
    fun connect(standby: Boolean = true) {
        open()
        socket.accept()
        socket.deliver(presence(standby))
    }

    /** 通話が成立し、ICE が接続された状態まで進める。画面共有の確認画面が表示されている。 */
    fun startCall(id: String = "c-1") {
        connect()
        beginCall(id)
        connectIce()
    }

    fun beginCall(id: String) {
        socket.deliver(CallStarted(id, emptyList(), "太郎"))
    }

    fun connectIce() {
        rtc.changeState(RtcConnection.State.CONNECTED)
        loop.advance()
    }
}

fun presence(standby: Boolean, busy: Boolean = false) = ViewerPresence(standby, "太郎", busy)
fun ended(reason: EndReason, id: String = "c-1") = CallEnded(id, reason)
