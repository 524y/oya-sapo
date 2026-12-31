/**
 * 結合テストで親の端末の代わりに実行するプログラム。
 *
 * 引数でサーバーの URL と端末トークンの保存先を指定し、標準入力で操作を受け付ける。
 * 状態と操作の結果は、1行1件の JSON で標準出力に出力する。
 */
package app.oyasapo.call.e2e

import app.oyasapo.call.CallAudio
import app.oyasapo.call.CallSession
import app.oyasapo.call.EventLoop
import app.oyasapo.call.PairingResult
import app.oyasapo.call.Server
import app.oyasapo.call.SessionState
import app.oyasapo.call.Timer
import app.oyasapo.call.protocol.MissingItem
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import okhttp3.OkHttpClient
import java.io.File
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import kotlin.system.exitProcess

private class ExecutorEventLoop : EventLoop {
    private val executor = Executors.newSingleThreadScheduledExecutor()

    override fun schedule(delayMillis: Long, task: () -> Unit): Timer {
        val future = executor.schedule({
            // Android のメインスレッドと同じく、例外が発生した場合は終了する。
            try {
                task()
            } catch (error: Throwable) {
                error.printStackTrace()
                exitProcess(1)
            }
        }, delayMillis, TimeUnit.MILLISECONDS)
        return Timer { future.cancel(false) }
    }
}

private class MemoryAudio : CallAudio {
    override var volume = 70
        private set
    override var inPhoneCall = false
        private set
    override val micSilenced get() = inPhoneCall
    private var onChange: (() -> Unit)? = null

    override fun start(onChange: () -> Unit) {
        this.onChange = onChange
    }

    override fun setVolume(percent: Int) {
        volume = percent
    }

    /** 通常の電話の通話を開始または終了する。 */
    fun setPhoneCall(active: Boolean) {
        inPhoneCall = active
        onChange?.invoke()
    }

    override fun stop() {
        onChange = null
    }
}

private fun output(type: String, body: JsonObjectBuilder.() -> Unit = {}) = println(
    buildJsonObject {
        put("type", type)
        body()
    },
)

private fun outputState(state: SessionState) = output("state") {
    put("name", state::class.simpleName)
    when (state) {
        is SessionState.InCall -> {
            put("peerName", state.peerName)
            put("connected", state.connected)
            put("screen", state.screenOffReason?.name ?: "SHARING")
        }
        is SessionState.Waiting -> put("viewerName", state.viewerName)
        is SessionState.Stopped -> put("reason", state.reason.name)
        else -> {}
    }
}

fun main(args: Array<String>) {
    val (url, tokenPath) = args
    val tokenFile = File(tokenPath)
    val server = Server(url, "oya-sapo-android/e2e", OkHttpClient())
    val loop = ExecutorEventLoop()
    val audio = MemoryAudio()
    val device by lazy { JvmAudioDevice() }
    val screen by lazy { JvmScreen { output("consent") } }
    val network = UdpNetwork()
    var session: CallSession? = null
    var missing = emptySet<MissingItem>()

    fun open() {
        val token = tokenFile.readText()
        session = session ?: CallSession(
            loop = loop,
            openWebSocket = { server.openWebSocket(token, it) },
            rtcFactory = { servers, listener -> JvmRtcConnection(device, screen, network, servers, listener) },
            audio = audio,
            screenCapture = screen,
            log = { System.err.println(it) },
            onStateChange = ::outputState,
        )
        session.setMissing(missing)
        session.setVisible(true)
    }

    output("ready")
    for (line in generateSequence(::readlnOrNull)) {
        val command = line.split(" ")
        loop.post {
            when (command[0]) {
                "pair" -> {
                    val current = if (tokenFile.exists()) tokenFile.readText() else null
                    when (val result = server.pair(command[1], command.drop(2).joinToString(" "), current)) {
                        is PairingResult.Success -> {
                            tokenFile.writeText(result.token)
                            output("paired") { put("sameToken", result.token == current) }
                        }
                        is PairingResult.Failure -> output("pairing_failed") { put("reason", result.name) }
                    }
                }
                "open" -> open()
                "hide" -> session!!.setVisible(false)
                "end" -> session!!.end()
                "allow" -> screen.answer(allowed = true)
                "deny" -> screen.answer(allowed = false)
                "stop_screen" -> screen.stopByUser()
                "lock" -> screen.lock()
                "unlock" -> screen.unlock()
                "phone_call" -> audio.setPhoneCall(command[1] == "start")
                "udp" -> network.online = command[1] == "on"
                "network_available" -> session!!.onNetworkAvailable()
                "network_change" -> {
                    network.change()
                    session!!.onNetworkChange()
                }
                "missing" -> {
                    missing = command.drop(1).map { MissingItem.valueOf(it.uppercase()) }.toSet()
                    session?.setMissing(missing)
                }
                "stats" -> output("stats") {
                    put("receivedLevel", if (session == null) 0 else device.receivedLevel.get())
                    put("volume", audio.volume)
                    put("capturing", screen.capturing)
                }
                else -> error("未定義の操作です: ${command[0]}")
            }
        }
    }
    // 標準入力が閉じられた場合は、テストが終了している。
    exitProcess(0)
}
