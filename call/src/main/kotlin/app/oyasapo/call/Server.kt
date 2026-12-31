package app.oyasapo.call

import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import java.io.IOException

sealed interface PairingResult {
    /** 端末トークンをログに出力しないように、toString には含めない。 */
    class Success(val token: String) : PairingResult

    enum class Failure : PairingResult {
        /** コードの誤り、期限切れ、失効。サーバーは理由を区別しない。 */
        INVALID_CODE,
        INVALID_NAME,
        RATE_LIMITED,

        /** サーバーに接続できない、または応答を解釈できない。 */
        UNAVAILABLE,

        /** サーバーには登録されたが、端末トークンを端末に保存できない。コードは使用済みになる。 */
        NOT_SAVED,
    }
}

/**
 * サーバーの API。
 *
 * @param userAgent アプリを識別する値。workers.dev では、ライブラリの既定の値が拒否される場合がある。
 */
class Server(url: String, private val userAgent: String, private val client: OkHttpClient) {
    private val base = url.toHttpUrl()

    /**
     * コードを発行した子を、この端末を使用できる人に追加する。応答を受信するまで、呼び出し元のスレッドを停止する。
     *
     * @param token 登録済みの端末のトークン。サーバーに登録が残っている場合は、同じトークンを返す。
     *   登録していない場合と、登録が解除されている場合は、新しい端末として登録する。
     */
    fun pair(code: String, name: String, token: String?): PairingResult {
        val body = buildJsonObject {
            put("code", normalizePairingCode(code))
            put("name", name.trim())
        }
        val request = request("api/device/pair").post(body.toString().toRequestBody(JSON))
            .apply { if (token != null) authorize(token) }.build()
        return try {
            client.newCall(request).execute().use { response ->
                val json = parseObject(response.body.string())
                when (response.code) {
                    201 -> json["token"].text()?.let { PairingResult.Success(it) }
                    400, 403 -> when (json["error"].text()) {
                        "invalid_code" -> PairingResult.Failure.INVALID_CODE
                        "invalid_name" -> PairingResult.Failure.INVALID_NAME
                        else -> null
                    }
                    429 -> PairingResult.Failure.RATE_LIMITED
                    else -> null
                } ?: PairingResult.Failure.UNAVAILABLE
            }
        } catch (_: IOException) {
            PairingResult.Failure.UNAVAILABLE
        }
    }

    fun openWebSocket(token: String, listener: WebSocketListener): WebSocket =
        client.newWebSocket(request("api/device/ws").authorize(token).build(), listener)

    private fun Request.Builder.authorize(token: String) = header("Authorization", "Bearer $token")

    private fun request(path: String) =
        Request.Builder().url(base.newBuilder().addPathSegments(path).build()).header("User-Agent", userAgent)
}

/** 空白や記号を除去する。日本語入力で入力された全角の数字も受け付ける。 */
fun normalizePairingCode(input: String): String =
    input.mapNotNull { it.digitToIntOrNull() }.joinToString("")

private val JSON = "application/json".toMediaType()

private fun parseObject(text: String): Map<String, Any?> = try {
    Json.parseToJsonElement(text) as? JsonObject
} catch (_: SerializationException) {
    null
} ?: emptyMap()

private fun Any?.text() = (this as? JsonPrimitive)?.takeIf { it.isString }?.content
