package app.oyasapo.call

import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import okhttp3.OkHttpClient
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertInstanceOf
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.DisplayName
import org.junit.jupiter.api.Test

class ServerTest {
    private val web = MockWebServer()
    private val client = OkHttpClient()
    private lateinit var server: Server

    @BeforeEach
    fun start() {
        web.start()
        server = Server(web.url("/").toString(), "oya-sapo-android/test", client)
    }

    @AfterEach
    fun stop() {
        web.close()
        client.dispatcher.executorService.shutdown()
    }

    private fun respond(status: Int, body: String) = web.enqueue(MockResponse(code = status, body = body))

    @Test
    @DisplayName("コードの空白を除去し、User-Agent を付けて登録を要求する")
    fun pairs() {
        respond(201, """{"deviceId":"d-1","token":"secret-token"}""")
        val result = assertInstanceOf(PairingResult.Success::class.java, server.pair("1234 5678", " 母のスマホ ", token = null))
        assertEquals("secret-token", result.token)
        assertFalse("secret-token" in result.toString())

        val request = web.takeRequest()
        assertEquals("POST /api/device/pair", "${request.method} ${request.url.encodedPath}")
        assertEquals("oya-sapo-android/test", request.headers["User-Agent"])
        assertEquals("""{"code":"12345678","name":"母のスマホ"}""", request.body?.utf8())
        assertNull(request.headers["Authorization"])
    }

    @Test
    @DisplayName("登録済みの端末では、端末トークンを付けて要求する")
    fun pairsWithToken() {
        respond(201, """{"deviceId":"d-1","token":"secret-token"}""")
        server.pair("12345678", "母のスマホ", token = "secret-token")
        assertEquals("Bearer secret-token", web.takeRequest().headers["Authorization"])
    }

    @Test
    @DisplayName("登録に失敗した理由を区別する")
    fun failures() {
        val cases = listOf(
            Triple(403, """{"error":"invalid_code"}""", PairingResult.Failure.INVALID_CODE),
            Triple(400, """{"error":"invalid_code"}""", PairingResult.Failure.INVALID_CODE),
            Triple(400, """{"error":"invalid_name"}""", PairingResult.Failure.INVALID_NAME),
            Triple(429, """{"error":"rate_limited"}""", PairingResult.Failure.RATE_LIMITED),
            Triple(403, "<html>Access</html>", PairingResult.Failure.UNAVAILABLE),
            Triple(500, """{"error":"internal_error"}""", PairingResult.Failure.UNAVAILABLE),
            Triple(201, "{}", PairingResult.Failure.UNAVAILABLE),
        )
        for ((status, body, expected) in cases) {
            respond(status, body)
            assertEquals(expected, server.pair("12345678", "端末", token = null), "$status $body")
        }
        web.close()
        assertEquals(PairingResult.Failure.UNAVAILABLE, server.pair("12345678", "端末", token = null))
    }

    @Test
    @DisplayName("全角の数字と区切りの記号を含むコードを受け付ける")
    fun normalizesCode() {
        assertEquals("12345678", normalizePairingCode("1234 5678"))
        assertEquals("12345678", normalizePairingCode("１２３４ー５６７８"))
        assertEquals("", normalizePairingCode("abc"))
    }

    @Test
    @DisplayName("WebSocket の接続に、端末トークンと User-Agent を付ける")
    fun opensWebSocket() {
        web.enqueue(MockResponse.Builder().webSocketUpgrade(object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                webSocket.close(1000, null)
            }
        }).build())
        val socket = server.openWebSocket("secret-token", object : WebSocketListener() {})
        val request = web.takeRequest()
        assertEquals("/api/device/ws", request.url.encodedPath)
        assertEquals("Bearer secret-token", request.headers["Authorization"])
        assertEquals("oya-sapo-android/test", request.headers["User-Agent"])
        socket.cancel()
    }
}
