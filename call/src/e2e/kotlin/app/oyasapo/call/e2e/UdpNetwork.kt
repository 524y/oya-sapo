package app.oyasapo.call.e2e

import app.oyasapo.call.protocol.IceCandidate
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.SocketAddress
import java.net.SocketException
import java.util.concurrent.ConcurrentHashMap
import kotlin.concurrent.thread

/**
 * 端末の回線のうち、子との間の UDP の通信を中継し、切断と回線の切り替えを再現する。
 *
 * 子の candidate のポートを中継のポートに変更して WebRTC に渡し、端末の candidate は子に通知しない。
 * このため、すべてのパケットが中継を経由する。中継は、端末のソケットごとに別のポートから子へ送信する(NAT と同じ動作)。
 * 端末と子が同じコンピューターで動作し、host 型の candidate を使用することを前提とする。
 */
class UdpNetwork {
    @Volatile
    var online = true
    private val relays = mutableListOf<Relay>()

    /** 別の回線に切り替える。これまでの経路は、以後は使用できない。 */
    @Synchronized
    fun change() {
        relays.forEach(Relay::close)
        relays.clear()
    }

    /** 子の candidate を、中継を経由する candidate に変更する。中継できない candidate の場合は null を返す。 */
    @Synchronized
    fun route(candidate: String): String? {
        // candidate:<foundation> <component> <protocol> <priority> <address> <port> typ <type> ...
        val fields = candidate.split(" ").toMutableList()
        if (!fields[2].equals("udp", ignoreCase = true) || fields[7] != "host") return null
        val relay = Relay(InetSocketAddress(InetAddress.getByName(fields[4]), fields[5].toInt()))
        relays += relay
        fields[5] = relay.port.toString()
        return fields.joinToString(" ")
    }

    private inner class Relay(private val viewer: InetSocketAddress) {
        /** 端末からは、子のアドレスの別のポートに見える。 */
        private val inner = DatagramSocket(0, viewer.address)
        private val outer = ConcurrentHashMap<SocketAddress, DatagramSocket>()
        val port: Int get() = inner.localPort

        init {
            receive(inner) { packet ->
                outer.getOrPut(packet.socketAddress) { openOuter(packet.socketAddress) }.forward(packet, viewer)
            }
        }

        private fun openOuter(phone: SocketAddress) = DatagramSocket().also { socket ->
            receive(socket) { inner.forward(it, phone) }
        }

        private fun DatagramSocket.forward(packet: DatagramPacket, to: SocketAddress) {
            if (online) send(DatagramPacket(packet.data, packet.length, to))
        }

        private fun receive(socket: DatagramSocket, action: (DatagramPacket) -> Unit) {
            thread(isDaemon = true, name = "udp") {
                try {
                    while (true) action(DatagramPacket(ByteArray(2048), 2048).also(socket::receive))
                } catch (_: SocketException) {
                    // close で終了した。
                }
            }
        }

        fun close() {
            inner.close()
            outer.values.forEach(DatagramSocket::close)
        }
    }
}

/** 子の candidate を、中継を経由する candidate に変更する。 */
fun UdpNetwork.route(candidate: IceCandidate): IceCandidate? =
    route(candidate.candidate)?.let { candidate.copy(candidate = it) }

/** SDP に含まれる子の candidate を、中継を経由する candidate に変更する。 */
fun UdpNetwork.routeSdp(sdp: String): String = sdp.lines().mapNotNull { line ->
    if (line.startsWith(CANDIDATE_LINE)) route(line.removePrefix("a="))?.let { "a=$it" } else line
}.joinToString("\r\n")

fun removeCandidates(sdp: String): String =
    sdp.lines().filterNot { it.startsWith(CANDIDATE_LINE) }.joinToString("\r\n")

private const val CANDIDATE_LINE = "a=candidate:"
