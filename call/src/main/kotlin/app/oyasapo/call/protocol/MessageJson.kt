package app.oyasapo.call.protocol

import app.oyasapo.call.protocol.Author.DEVICE
import app.oyasapo.call.protocol.Author.SERVER
import app.oyasapo.call.protocol.Author.VIEWER
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.putJsonObject

sealed interface ParseResult {
    data class Success(val message: Message) : ParseResult

    /** detail には項目の位置だけを含める。値(SDP など)は含めない。 */
    data class Failure(val code: ErrorCode, val detail: String) : ParseResult
}

/** 受信した文字列を検証する。authors には、受け入れる作成元を指定する。未定義の項目は無視する。 */
fun parseMessage(raw: String, authors: Set<Author>): ParseResult {
    if (raw.length > MAX_MESSAGE_LENGTH) return bad("メッセージが長すぎます")
    val source = try {
        Json.parseToJsonElement(raw)
    } catch (_: SerializationException) {
        return bad("JSON ではありません")
    }
    if (source !is JsonObject) return bad("オブジェクトが必要です")
    if (source["v"].integer() != PROTOCOL_VERSION) {
        return ParseResult.Failure(ErrorCode.UNSUPPORTED_VERSION, "v に対応していません")
    }
    val type = source["type"].string()
    val definition = definitions[type] ?: return bad("type が未定義です")
    if (definition.authors.none { it in authors }) return bad("$type: この送信元からは受信できません")
    return try {
        ParseResult.Success(definition.read(Fields(source, type!!)))
    } catch (error: FieldException) {
        bad(error.message!!)
    }
}

private fun bad(detail: String) = ParseResult.Failure(ErrorCode.BAD_MESSAGE, detail)

private class Definition(val authors: Set<Author>, val read: Fields.() -> Message)

private fun define(vararg authors: Author, read: Fields.() -> Message) = Definition(authors.toSet(), read)

private val definitions: Map<String, Definition> = mapOf(
    "viewer.standby" to define(VIEWER) { ViewerStandby(boolean("active"), optional("displayName") { name(it) }) },
    "viewer.presence" to define(SERVER) {
        ViewerPresence(boolean("standby"), nullable("displayName") { name(it) }, boolean("busy"))
    },
    "device.status" to define(DEVICE) {
        DeviceStatus(array("missing", MissingItem.entries.size) { oneOf(it, MissingItem.entries) })
    },
    "call.start" to define(DEVICE) { CallStart },
    "call.started" to define(SERVER) {
        val servers = array("iceServers", 8) { index ->
            child(index).run {
                IceServer(
                    urls = array("urls", 16) { text(it, 1..256) },
                    username = optional("username") { text(it, 1..512) },
                    credential = optional("credential") { text(it, 1..512) },
                )
            }
        }
        CallStarted(callId(), servers, name("peerName"))
    },
    "call.state" to define(DEVICE, VIEWER) { CallState(callId(), oneOf("state", IceState.entries)) },
    "call.confirm" to define(SERVER) { CallConfirm(callId(), integer("timeoutSeconds", 0..3600)) },
    "call.continue" to define(VIEWER) { CallContinue(callId()) },
    "call.end" to define(DEVICE, VIEWER) { CallEnd(callId()) },
    "call.ended" to define(SERVER) { CallEnded(callId(), oneOf("reason", EndReason.entries)) },
    "call.resume" to define(DEVICE, VIEWER) { CallResume(callId()) },
    "rtc.offer" to define(DEVICE) { RtcOffer(callId(), sdp()) },
    "rtc.answer" to define(VIEWER) { RtcAnswer(callId(), sdp()) },
    "rtc.ice" to define(DEVICE, VIEWER) {
        val candidate = nullable("candidate") {
            child(it).run {
                IceCandidate(
                    candidate = text("candidate", 0..2048),
                    sdpMid = nullable("sdpMid") { key -> text(key, 0..64) },
                    sdpMLineIndex = nullable("sdpMLineIndex") { key -> integer(key, 0..255) },
                )
            }
        }
        RtcIce(callId(), candidate)
    },
    "screen.request" to define(VIEWER) { ScreenRequest(callId()) },
    "screen.state" to define(DEVICE) {
        val state = oneOf("state", ScreenSharing.entries)
        ScreenState(callId(), state, nullable("reason") { oneOf(it, ScreenReason.entries) })
    },
    "audio.state" to define(DEVICE, VIEWER) {
        AudioState(
            callId = callId(),
            muted = boolean("muted"),
            micSilenced = boolean("micSilenced"),
            inPhoneCall = boolean("inPhoneCall"),
            volume = optional("volume") { volume(it) },
        )
    },
    "audio.volume" to define(VIEWER) { AudioVolume(callId(), volume("volume")) },
    "error" to define(SERVER) {
        ErrorMessage(oneOf("code", ErrorCode.entries), optional("callId") { callId(it) })
    },
)

private fun Fields.callId(key: String = "callId") = text(key, 1..64)
private fun Fields.name(key: String) = text(key, 1..MAX_NAME_LENGTH)
private fun Fields.sdp() = text("sdp", 1..48 * 1024)
private fun Fields.volume(key: String) = integer(key, 0..100)

private class FieldException(message: String) : Exception(message)

/** JSON オブジェクトの項目を検証して読み取る。検証に失敗した場合は FieldException を送出する。 */
private class Fields(private val source: Map<String, JsonElement>, private val path: String) {
    fun boolean(key: String): Boolean =
        (source[key] as? JsonPrimitive)?.takeUnless { it.isString }?.content?.toBooleanStrictOrNull()
            ?: fail(key, "true または false が必要です")

    fun integer(key: String, range: IntRange): Int =
        source[key].integer()?.takeIf { it in range }
            ?: fail(key, "${range.first} 以上 ${range.last} 以下の整数が必要です")

    fun text(key: String, length: IntRange): String =
        source[key].string()?.takeIf { it.length in length }
            ?: fail(key, "${length.first} 文字以上 ${length.last} 文字以下の文字列が必要です")

    fun <E : Enum<E>> oneOf(key: String, values: List<E>): E {
        val value = source[key].string()
        return values.find { it.wireName == value }
            ?: fail(key, "${values.joinToString(" / ") { it.wireName }} のいずれかが必要です")
    }

    fun child(key: String) =
        Fields(source[key] as? JsonObject ?: fail(key, "オブジェクトが必要です"), "$path.$key")

    /** 項目がない場合だけ null を返す。 */
    fun <T> optional(key: String, read: Fields.(String) -> T): T? = if (key in source) read(key) else null

    /** 項目の値が null の場合だけ null を返す。項目がない場合は検証に失敗する。 */
    fun <T> nullable(key: String, read: Fields.(String) -> T): T? = if (source[key] is JsonNull) null else read(key)

    /** 配列の各要素を、添字を項目名とするオブジェクトとして読み取る。 */
    fun <T> array(key: String, max: Int, read: Fields.(String) -> T): List<T> {
        val values = (source[key] as? JsonArray)?.takeIf { it.size <= max } ?: fail(key, "$max 件以下の配列が必要です")
        val items = Fields(values.withIndex().associate { (i, value) -> "$i" to value }, "$path.$key")
        return values.indices.map { items.read("$it") }
    }

    private fun fail(key: String, expected: String): Nothing = throw FieldException("$path.$key: $expected")
}

private fun JsonElement?.string(): String? = (this as? JsonPrimitive)?.takeIf { it.isString }?.content

/** 1.0 のように小数点を含む表記も、整数として扱う(TypeScript の Number.isInteger と同じ)。 */
private fun JsonElement?.integer(): Int? {
    val value = (this as? JsonPrimitive)?.takeUnless { it.isString }?.content?.toDoubleOrNull() ?: return null
    return value.toInt().takeIf { it.toDouble() == value }
}

private val Enum<*>.wireName: String get() = name.lowercase()

fun encodeMessage(message: Message): String = buildJsonObject {
    put("v", PROTOCOL_VERSION)
    putBody(message)
}.toString()

private fun JsonObjectBuilder.putBody(message: Message) {
    fun type(type: String) {
        put("type", type)
        if (message is CallMessage) put("callId", message.callId)
    }
    when (message) {
        is ViewerStandby -> {
            type("viewer.standby")
            put("active", message.active)
            putOptional("displayName", message.displayName)
        }
        is ViewerPresence -> {
            type("viewer.presence")
            put("standby", message.standby)
            put("displayName", message.displayName)
            put("busy", message.busy)
        }
        is DeviceStatus -> {
            type("device.status")
            putJsonArray("missing") { message.missing.forEach { add(it.wireName) } }
        }
        CallStart -> type("call.start")
        is CallStarted -> {
            type("call.started")
            put("iceServers", JsonArray(message.iceServers.map { it.toJson() }))
            put("peerName", message.peerName)
        }
        is CallState -> {
            type("call.state")
            put("state", message.state.wireName)
        }
        is CallConfirm -> {
            type("call.confirm")
            put("timeoutSeconds", message.timeoutSeconds)
        }
        is CallContinue -> type("call.continue")
        is CallEnd -> type("call.end")
        is CallEnded -> {
            type("call.ended")
            put("reason", message.reason.wireName)
        }
        is CallResume -> type("call.resume")
        is RtcOffer -> {
            type("rtc.offer")
            put("sdp", message.sdp)
        }
        is RtcAnswer -> {
            type("rtc.answer")
            put("sdp", message.sdp)
        }
        is RtcIce -> {
            type("rtc.ice")
            put("candidate", message.candidate?.toJson() ?: JsonNull)
        }
        is ScreenRequest -> type("screen.request")
        is ScreenState -> {
            type("screen.state")
            put("state", message.state.wireName)
            put("reason", message.reason?.wireName)
        }
        is AudioState -> {
            type("audio.state")
            put("muted", message.muted)
            put("micSilenced", message.micSilenced)
            put("inPhoneCall", message.inPhoneCall)
            message.volume?.let { put("volume", it) }
        }
        is AudioVolume -> {
            type("audio.volume")
            put("volume", message.volume)
        }
        is ErrorMessage -> {
            type("error")
            putOptional("callId", message.callId)
            put("code", message.code.wireName)
        }
    }
}

private fun IceServer.toJson() = buildJsonObject {
    putJsonArray("urls") { urls.forEach { add(it) } }
    putOptional("username", username)
    putOptional("credential", credential)
}

private fun IceCandidate.toJson() = buildJsonObject {
    put("candidate", candidate)
    put("sdpMid", sdpMid)
    put("sdpMLineIndex", sdpMLineIndex)
}

private fun JsonObjectBuilder.putOptional(key: String, value: String?) {
    if (value != null) put(key, value)
}
