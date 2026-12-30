package app.oyasapo.call.protocol

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertInstanceOf
import org.junit.jupiter.api.DisplayName
import org.junit.jupiter.api.DynamicTest
import org.junit.jupiter.api.DynamicTest.dynamicTest
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.TestFactory
import java.io.File

class MessageJsonTest {
    private val testdata = Json.parseToJsonElement(File(System.getProperty("oyasapo.testdata")).readText()).jsonObject

    private fun cases(key: String) = testdata.getValue(key).jsonArray.map { it.jsonObject }
    private fun JsonObject.text(key: String) = getValue(key).jsonPrimitive.content
    private fun JsonObject.author() = setOf(Author.valueOf(text("author").uppercase()))

    @TestFactory
    @DisplayName("共通テストデータの valid を解析し、JSON へ戻せる")
    fun validMessages(): List<DynamicTest> = cases("valid").map { case ->
        dynamicTest(case.text("name")) {
            val json = case.getValue("json")
            val result = parseMessage(json.toString(), case.author())
            val message = assertInstanceOf(ParseResult.Success::class.java, result).message
            assertEquals(case["expected"] ?: json, Json.parseToJsonElement(encodeMessage(message)))
        }
    }

    @TestFactory
    @DisplayName("共通テストデータの invalid を拒否する")
    fun invalidMessages(): List<DynamicTest> = cases("invalid").map { case ->
        dynamicTest(case.text("name")) {
            val raw = case["raw"]?.jsonPrimitive?.content ?: case.getValue("json").toString()
            val result = parseMessage(raw, case.author())
            assertEquals(
                case.text("code"),
                assertInstanceOf(ParseResult.Failure::class.java, result).code.name.lowercase(),
            )
        }
    }

    @Test
    @DisplayName("上限を超える長さのメッセージを拒否する")
    fun tooLongMessage() {
        val raw = """{"v":1,"type":"call.start","padding":"${"a".repeat(MAX_MESSAGE_LENGTH)}"}"""
        assertInstanceOf(ParseResult.Failure::class.java, parseMessage(raw, setOf(Author.DEVICE)))
    }

    @Test
    @DisplayName("エラーの詳細とメッセージの文字列表現に、値を含めない")
    fun noSecretsInText() {
        val failure = parseMessage(
            """{"v":1,"type":"rtc.offer","callId":"c-1","sdp":["secret"]}""", setOf(Author.DEVICE),
        ) as ParseResult.Failure
        assertFalse("secret" in failure.detail)

        val messages = listOf(
            RtcOffer("c-1", "secret"),
            RtcAnswer("c-1", "secret"),
            RtcIce("c-1", IceCandidate("secret", "0", 0)),
            CallStarted("c-1", listOf(IceServer(listOf("turn:example.com"), "secret", "secret")), "太郎"),
        )
        for (message in messages) assertFalse("secret" in message.toString(), message.javaClass.simpleName)
    }
}
