package app.oyasapo.call

import app.oyasapo.call.protocol.AudioState
import app.oyasapo.call.protocol.AudioVolume
import app.oyasapo.call.protocol.CLOSE_REPLACED
import app.oyasapo.call.protocol.CLOSE_REVOKED
import app.oyasapo.call.protocol.CallEnd
import app.oyasapo.call.protocol.CallMessage
import app.oyasapo.call.protocol.CallResume
import app.oyasapo.call.protocol.CallStart
import app.oyasapo.call.protocol.CallState
import app.oyasapo.call.protocol.DeviceStatus
import app.oyasapo.call.protocol.EndReason
import app.oyasapo.call.protocol.ErrorCode
import app.oyasapo.call.protocol.ErrorMessage
import app.oyasapo.call.protocol.IceCandidate
import app.oyasapo.call.protocol.IceState
import app.oyasapo.call.protocol.MissingItem
import app.oyasapo.call.protocol.PONG
import app.oyasapo.call.protocol.RtcAnswer
import app.oyasapo.call.protocol.RtcIce
import app.oyasapo.call.protocol.RtcOffer
import app.oyasapo.call.protocol.ScreenReason
import app.oyasapo.call.protocol.ScreenRequest
import app.oyasapo.call.protocol.ScreenSharing
import app.oyasapo.call.protocol.ScreenState
import app.oyasapo.call.protocol.ViewerPresence
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotSame
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.DisplayName
import org.junit.jupiter.api.Nested
import org.junit.jupiter.api.Test

class CallSessionTest {
    private var phone = Phone()

    private val statusOk = DeviceStatus(emptyList())
    private val inCall = inCall(ScreenReason.REQUESTING)
    private val screenOff = screenOff(ScreenReason.NOT_STARTED)
    private val sharing = ScreenState("c-1", ScreenSharing.SHARING, null)
    private fun inCall(screenOffReason: ScreenReason?) = SessionState.InCall("太郎", connected = true, screenOffReason)
    private fun screenOff(reason: ScreenReason, id: String = "c-1") = ScreenState(id, ScreenSharing.OFF, reason)
    private fun audioState(volume: Int = 70, micSilenced: Boolean = false, inPhoneCall: Boolean = false) =
        AudioState("c-1", muted = false, micSilenced, inPhoneCall, volume)
    private fun candidate(name: String) = IceCandidate(name, "0", 0)

    /** 閲覧ページは、ICE restart を行うたびに ice-ufrag を変更する。 */
    private fun answer(ufrag: String) = RtcAnswer("c-1", "v=0\r\na=ice-ufrag:$ufrag\r\na=ice-pwd:x\r\n")

    @Nested
    @DisplayName("待機と発信")
    inner class Starting {
        @Test
        @DisplayName("子が待機していない場合は、接続したまま待つ")
        fun waits() {
            phone.open()
            assertEquals(SessionState.Connecting, phone.state)
            phone.socket.accept()
            phone.socket.deliver(presence(standby = false))
            assertEquals(SessionState.Waiting("太郎", busy = false), phone.state)
            assertEquals(listOf(statusOk), phone.socket.take())
        }

        @Test
        @DisplayName("子が待機を始めると、call.start を送信する")
        fun startsWhenViewerIsReady() {
            phone.connect(standby = false)
            phone.socket.take()
            phone.socket.deliver(presence(standby = true))
            assertEquals(listOf(CallStart), phone.socket.take())
            assertEquals(SessionState.Starting("太郎"), phone.state)
        }

        @Test
        @DisplayName("device.status を call.start より前に送信する")
        fun sendsDeviceStatusFirst() {
            phone.connect()
            assertEquals(listOf(statusOk, CallStart), phone.socket.take())
        }

        @Test
        @DisplayName("応答を待つ間に viewer.presence を受信しても、call.start を重複して送信しない")
        fun doesNotRepeatStart() {
            phone.connect()
            phone.socket.take()
            phone.socket.deliver(presence(standby = true))
            assertEquals(emptyList<Any>(), phone.socket.take())
        }

        @Test
        @DisplayName("別の端末がサポート中の場合は、終わるまで待つ")
        fun waitsWhileBusy() {
            phone.open()
            phone.socket.accept()
            phone.socket.deliver(presence(standby = true, busy = true))
            assertEquals(SessionState.Waiting("太郎", busy = true), phone.state)
            assertEquals(listOf(statusOk), phone.socket.take())
            phone.socket.deliver(presence(standby = true))
            assertEquals(listOf(CallStart), phone.socket.take())
        }

        @Test
        @DisplayName("マイクの許可がない間は発信せず、許可された時点で発信する")
        fun waitsForMicrophone() {
            phone.session.setMissing(setOf(MissingItem.NOTIFICATIONS, MissingItem.MICROPHONE))
            phone.connect()
            assertEquals(
                listOf(DeviceStatus(listOf(MissingItem.MICROPHONE, MissingItem.NOTIFICATIONS))), phone.socket.take(),
            )
            phone.session.setMissing(setOf(MissingItem.NOTIFICATIONS))
            assertEquals(listOf(DeviceStatus(listOf(MissingItem.NOTIFICATIONS)), CallStart), phone.socket.take())
        }

        @Test
        @DisplayName("device.status は、内容が変わったときだけ送信する")
        fun sendsDeviceStatusOnChange() {
            phone.startCall()
            phone.socket.take()
            phone.session.setMissing(emptySet())
            assertEquals(emptyList<Any>(), phone.socket.take())
            phone.session.setMissing(setOf(MissingItem.NOTIFICATIONS))
            assertEquals(listOf(DeviceStatus(listOf(MissingItem.NOTIFICATIONS))), phone.socket.take())
        }

        @Test
        @DisplayName("発信の直前に子が待機を解除した場合は、次の待機を待つ")
        fun viewerUnavailable() {
            phone.connect()
            phone.socket.take()
            phone.socket.deliver(ErrorMessage(ErrorCode.VIEWER_UNAVAILABLE))
            assertEquals(SessionState.Waiting("太郎", busy = false), phone.state)
            phone.socket.deliver(presence(standby = true))
            assertEquals(listOf(CallStart), phone.socket.take())
        }

        @Test
        @DisplayName("発信の直前に別の端末が通話を始めた場合は、サポート中と表示する")
        fun busyError() {
            phone.connect()
            phone.socket.deliver(ErrorMessage(ErrorCode.BUSY))
            assertEquals(SessionState.Waiting("太郎", busy = true), phone.state)
        }

        @Test
        @DisplayName("device.status に対応していないサーバーのエラーでは、発信を取りやめない")
        fun ignoresOtherErrors() {
            phone.connect()
            phone.socket.deliver(ErrorMessage(ErrorCode.BAD_MESSAGE))
            assertEquals(SessionState.Starting("太郎"), phone.state)
        }

        @Test
        @DisplayName("30秒以内に応答がない場合は、もう一度 call.start を送信する")
        fun retriesStart() {
            phone.connect()
            phone.socket.take()
            phone.loop.advance(29_000)
            assertEquals(emptyList<Any>(), phone.socket.take())
            phone.loop.advance(1_000)
            assertEquals(listOf(CallStart), phone.socket.take())
        }

        @Test
        @DisplayName("背面で30秒以内に応答がない場合は、接続を終了する")
        fun givesUpInBackground() {
            phone.connect()
            phone.session.setVisible(false)
            assertEquals(SessionState.Starting("太郎"), phone.state)
            phone.loop.advance(30_000)
            assertEquals(SessionState.Closed, phone.state)
            assertEquals(1000, phone.socket.closeCode)
        }

        @Test
        @DisplayName("発信を取りやめた後に成立した通話は、終了を要求する")
        fun endsUnexpectedCall() {
            phone.connect()
            phone.socket.deliver(ErrorMessage(ErrorCode.VIEWER_UNAVAILABLE))
            phone.socket.take()
            phone.beginCall("c-1")
            assertEquals(listOf(CallEnd("c-1")), phone.socket.take())
            assertTrue(phone.rtcs.isEmpty())
        }
    }

    @Nested
    @DisplayName("通話")
    inner class InCall {
        @Test
        @DisplayName("成立すると、音声を開始し、状態と offer を送信する")
        fun begins() {
            phone.connect()
            phone.socket.take()
            phone.beginCall("c-1")
            assertEquals(SessionState.InCall("太郎", connected = null, ScreenReason.NOT_STARTED), phone.state)
            assertTrue(phone.audio.active)
            assertEquals(listOf(screenOff, audioState(), RtcOffer("c-1", "offer-1")), phone.socket.take())
        }

        @Test
        @DisplayName("answer が届くまで、5秒ごとに同じ offer を再送する")
        fun resendsOffer() {
            phone.connect()
            phone.beginCall("c-1")
            phone.socket.take()
            phone.loop.advance(4_999)
            assertEquals(emptyList<Any>(), phone.socket.take())
            phone.loop.advance(1)
            assertEquals(listOf(RtcOffer("c-1", "offer-1")), phone.socket.take())
            phone.loop.advance(5_000)
            assertEquals(listOf(RtcOffer("c-1", "offer-1")), phone.socket.take())
            assertEquals(listOf(false), phone.rtc.offers)

            phone.socket.deliver(RtcAnswer("c-1", "answer-1"))
            phone.loop.advance(20_000)
            assertEquals(emptyList<Any>(), phone.socket.take())
        }

        @Test
        @DisplayName("再送した offer に対する2件目の answer は無視する")
        fun ignoresSecondAnswer() {
            phone.connect()
            phone.beginCall("c-1")
            phone.loop.advance(5_000)
            phone.socket.deliver(RtcAnswer("c-1", "answer-1"))
            phone.socket.deliver(RtcAnswer("c-1", "answer-2"))
            assertEquals(listOf("answer-1"), phone.rtc.answers)
        }

        @Test
        @DisplayName("answer より先に届いた candidate は、answer の後に適用する")
        fun holdsCandidates() {
            phone.connect()
            phone.beginCall("c-1")
            phone.socket.deliver(RtcIce("c-1", candidate("a")))
            assertEquals(emptyList<Any>(), phone.rtc.candidates)
            phone.socket.deliver(RtcAnswer("c-1", "answer-1"))
            phone.socket.deliver(RtcIce("c-1", candidate("b")))
            phone.socket.deliver(RtcIce("c-1", null))
            assertEquals(listOf(candidate("a"), candidate("b")), phone.rtc.candidates)
        }

        @Test
        @DisplayName("収集した candidate と収集の完了を送信する")
        fun sendsCandidates() {
            phone.startCall()
            phone.socket.take()
            phone.rtc.gather(candidate("a"))
            phone.rtc.gather(null)
            phone.loop.advance()
            assertEquals(listOf(RtcIce("c-1", candidate("a")), RtcIce("c-1", null)), phone.socket.take())
        }

        @Test
        @DisplayName("ICE の状態が変わるたびに call.state を送信する")
        fun reportsIceState() {
            phone.connect()
            phone.beginCall("c-1")
            phone.socket.take()
            phone.connectIce()
            assertEquals(inCall, phone.state)
            phone.connectIce()
            phone.rtc.changeState(RtcConnection.State.DISCONNECTED)
            phone.loop.advance()
            assertEquals(SessionState.InCall("太郎", connected = false, ScreenReason.REQUESTING), phone.state)
            assertEquals(
                listOf(
                    CallState("c-1", IceState.CONNECTED), screenOff(ScreenReason.REQUESTING),
                    CallState("c-1", IceState.DISCONNECTED),
                ),
                phone.socket.take(),
            )
        }

        @Test
        @DisplayName("ICE の接続に失敗すると、ICE restart の offer を送信する")
        fun restartsIce() {
            phone.startCall()
            phone.socket.deliver(RtcAnswer("c-1", "answer-1"))
            phone.socket.take()
            phone.rtc.changeState(RtcConnection.State.DISCONNECTED)
            phone.rtc.changeState(RtcConnection.State.FAILED)
            phone.loop.advance()
            assertEquals(listOf(false, true), phone.rtc.offers)
            assertEquals(
                listOf(CallState("c-1", IceState.DISCONNECTED), RtcOffer("c-1", "offer-2")), phone.socket.take(),
            )
            phone.socket.deliver(RtcIce("c-1", candidate("new")))
            assertEquals(emptyList<Any>(), phone.rtc.candidates)
            phone.socket.deliver(RtcAnswer("c-1", "answer-2"))
            assertEquals(listOf("answer-1", "answer-2"), phone.rtc.answers)
            assertEquals(listOf(candidate("new")), phone.rtc.candidates)
        }

        /** ICE restart の後は、candidate の組を作成すると DISCONNECTED になり、すべて失敗すると再び FAILED になる。 */
        @Test
        @DisplayName("1回目の ICE restart が失敗した場合は、もう一度 ICE restart を行う")
        fun restartsIceAgain() {
            phone.startCall()
            phone.socket.deliver(answer("a"))
            phone.rtc.changeState(RtcConnection.State.DISCONNECTED)
            phone.rtc.changeState(RtcConnection.State.FAILED)
            phone.loop.advance()
            phone.socket.deliver(answer("b"))
            phone.socket.take()

            phone.rtc.changeState(RtcConnection.State.DISCONNECTED)
            phone.loop.advance(15_000)
            assertEquals(emptyList<Any>(), phone.socket.take())
            phone.rtc.changeState(RtcConnection.State.FAILED)
            phone.loop.advance()
            assertEquals(listOf(RtcOffer("c-1", "offer-3")), phone.socket.take())
            phone.socket.deliver(answer("c"))
            phone.connectIce()
            assertEquals(listOf(false, true, true), phone.rtc.offers)
            assertEquals(3, phone.rtc.answers.size)
            assertEquals(inCall, phone.state)
        }

        @Test
        @DisplayName("answer を待つ間に接続に失敗した場合は、answer を適用した後に ICE restart を行う")
        fun failsWhileNegotiating() {
            phone.startCall()
            phone.socket.deliver(answer("a"))
            phone.rtc.changeState(RtcConnection.State.FAILED)
            phone.loop.advance()
            phone.rtc.changeState(RtcConnection.State.DISCONNECTED)
            phone.rtc.changeState(RtcConnection.State.FAILED)
            phone.loop.advance()
            assertEquals(listOf(false, true), phone.rtc.offers, "同時に交換する offer は1件に限定する")
            phone.socket.deliver(answer("b"))
            phone.loop.advance()
            assertEquals(listOf(false, true, true), phone.rtc.offers)
        }

        @Test
        @DisplayName("子が音量を変更すると、適用後の音量を通知する")
        fun changesVolume() {
            phone.startCall()
            phone.socket.take()
            phone.socket.deliver(AudioVolume("c-1", 40))
            assertEquals(40, phone.audio.volume)
            assertEquals(listOf(audioState(40)), phone.socket.take())
        }

        @Test
        @DisplayName("端末のボタンで音量が変わると、子に通知する")
        fun reportsVolumeKeys() {
            phone.startCall()
            phone.socket.take()
            phone.audio.pressVolumeKey(20)
            assertEquals(listOf(audioState(20)), phone.socket.take())
        }

        @Test
        @DisplayName("電話の通話の開始と終了、マイクの無音を子に通知する")
        fun reportsPhoneCall() {
            phone.startCall()
            phone.socket.take()
            phone.audio.setPhoneCall(true)
            assertEquals(
                listOf(audioState(inPhoneCall = true), audioState(inPhoneCall = true, micSilenced = true)),
                phone.socket.take(),
            )
            phone.audio.setPhoneCall(false)
            assertEquals(audioState(), phone.socket.take().last())
        }

        @Test
        @DisplayName("WebSocket の切断中に電話の状態が変わった場合は、再接続後に最新の状態だけを送信する")
        fun resendsPhoneCall() {
            phone.startCall()
            phone.socket.fail()
            phone.audio.setPhoneCall(true)
            phone.loop.advance(700)
            phone.socket.accept()
            assertEquals(
                listOf(audioState(inPhoneCall = true, micSilenced = true)),
                phone.socket.take().filterIsInstance<AudioState>(),
            )
        }

        @Test
        @DisplayName("別の通話に宛てたメッセージは無視する")
        fun ignoresOtherCalls() {
            phone.startCall()
            phone.socket.deliver(AudioVolume("c-0", 40))
            phone.socket.deliver(RtcAnswer("c-0", "answer"))
            phone.socket.deliver(ended(EndReason.ENDED_BY_VIEWER, "c-0"))
            assertEquals(70, phone.audio.volume)
            assertEquals(emptyList<Any>(), phone.rtc.answers)
            assertEquals(inCall, phone.state)
        }
    }

    @Nested
    @DisplayName("画面共有")
    inner class Screen {
        private fun screenStates() = phone.socket.take().filterIsInstance<ScreenState>()
        private fun requestByViewer(id: String = "c-1") = phone.socket.deliver(ScreenRequest(id))

        @Test
        @DisplayName("音声がつながると確認画面を表示し、許可されると送信を開始する")
        fun sharesAfterConnecting() {
            phone.connect()
            phone.beginCall("c-1")
            assertEquals(0, phone.screen.requests)
            phone.socket.take()
            phone.connectIce()
            assertEquals(1, phone.screen.requests)
            assertFalse(phone.rtc.screenEnabled)
            assertEquals(listOf(screenOff(ScreenReason.REQUESTING)), screenStates())

            phone.screen.allow()
            assertTrue(phone.rtc.screenEnabled)
            assertEquals(inCall(null), phone.state)
            assertEquals(listOf(sharing), screenStates())
            // 映像の開始では再ネゴシエーションを行わない。
            assertEquals(listOf(false), phone.rtc.offers)
        }

        @Test
        @DisplayName("ICE の再接続では、確認画面をもう一度表示しない")
        fun asksOnlyOnce() {
            phone.startCall()
            phone.screen.deny()
            phone.rtc.changeState(RtcConnection.State.DISCONNECTED)
            phone.connectIce()
            assertEquals(1, phone.screen.requests)
            assertEquals(inCall(ScreenReason.DENIED), phone.state)
        }

        @Test
        @DisplayName("拒否された場合は通話を続け、子の依頼で確認画面をもう一度表示する")
        fun asksAgainAfterDenial() {
            phone.startCall()
            phone.socket.take()
            phone.screen.deny()
            assertEquals(inCall(ScreenReason.DENIED), phone.state)
            assertTrue(phone.audio.active)
            requestByViewer()
            assertEquals(2, phone.screen.requests)
            phone.screen.allow()
            assertEquals(
                listOf(screenOff(ScreenReason.DENIED), screenOff(ScreenReason.REQUESTING), sharing), screenStates(),
            )
        }

        @Test
        @DisplayName("端末の操作で停止すると送信も停止し、子の依頼で再開する")
        fun resumesAfterStop() {
            phone.startCall()
            phone.screen.allow()
            phone.socket.take()
            phone.screen.stopByUser()
            assertFalse(phone.rtc.screenEnabled)
            assertEquals(inCall(ScreenReason.STOPPED_BY_DEVICE), phone.state)
            requestByViewer()
            phone.screen.allow()
            assertTrue(phone.rtc.screenEnabled)
            assertEquals(
                listOf(screenOff(ScreenReason.STOPPED_BY_DEVICE), screenOff(ScreenReason.REQUESTING), sharing),
                screenStates(),
            )
        }

        @Test
        @DisplayName("OS の制限で開始できなかった場合は、子に通知し、依頼を受けて再開する")
        fun reportsFailure() {
            phone.startCall()
            phone.socket.take()
            phone.screen.failToStart()
            assertEquals(listOf(screenOff(ScreenReason.STOPPED_BY_SYSTEM)), screenStates())
            requestByViewer()
            phone.screen.allow()
            assertEquals(inCall(null), phone.state)
        }

        @Test
        @DisplayName("共有中の依頼は無視し、確認画面の表示中の依頼では前面に表示し直す")
        fun repeatedRequests() {
            phone.startCall()
            phone.socket.take()
            requestByViewer()
            assertEquals(2, phone.screen.requests)
            assertEquals(emptyList<Any>(), screenStates())
            phone.screen.allow()
            requestByViewer()
            assertEquals(2, phone.screen.requests)
            assertEquals(listOf(sharing), screenStates())
        }

        @Test
        @DisplayName("別の通話に宛てた依頼は無視する")
        fun ignoresOtherCalls() {
            phone.startCall()
            phone.screen.deny()
            requestByViewer("c-0")
            assertEquals(1, phone.screen.requests)
        }

        @Test
        @DisplayName("最初の接続に失敗し、ICE restart で接続した場合も、確認画面を自動で表示する")
        fun asksAfterFailedAttempt() {
            phone.connect()
            phone.beginCall("c-1")
            phone.socket.deliver(answer("a"))
            phone.rtc.changeState(RtcConnection.State.FAILED)
            phone.loop.advance()
            assertEquals(0, phone.screen.requests)
            assertEquals(SessionState.InCall("太郎", connected = null, ScreenReason.NOT_STARTED), phone.state)
            phone.connectIce()
            assertEquals(1, phone.screen.requests)
        }

        @Test
        @DisplayName("画面のロックで停止した場合は、解除されると確認画面を自動で表示する")
        fun asksAfterUnlock() {
            phone.startCall()
            phone.screen.allow()
            phone.socket.take()
            phone.screen.lock()
            assertFalse(phone.rtc.screenEnabled)
            assertEquals(1, phone.screen.requests)
            phone.screen.unlock()
            assertEquals(2, phone.screen.requests)
            phone.screen.allow()
            assertEquals(
                listOf(screenOff(ScreenReason.SCREEN_LOCKED), screenOff(ScreenReason.REQUESTING), sharing),
                screenStates(),
            )
        }

        @Test
        @DisplayName("ロック中に依頼を受けても、解除されるまで確認画面を表示しない")
        fun waitsForUnlock() {
            phone.startCall()
            phone.screen.deny()
            phone.screen.lock()
            phone.socket.take()
            requestByViewer()
            assertEquals(1, phone.screen.requests)
            assertEquals(listOf(screenOff(ScreenReason.SCREEN_LOCKED)), screenStates())
            phone.screen.unlock()
            assertEquals(2, phone.screen.requests)
        }

        @Test
        @DisplayName("ロック中に音声がつながった場合も、解除されてから確認画面を表示する")
        fun connectsWhileLocked() {
            phone.connect()
            phone.beginCall("c-1")
            phone.screen.lock()
            phone.connectIce()
            assertEquals(0, phone.screen.requests)
            assertEquals(inCall(ScreenReason.SCREEN_LOCKED), phone.state)
            phone.screen.unlock()
            assertEquals(1, phone.screen.requests)
        }

        @Test
        @DisplayName("確認画面の表示中にロックされて閉じた場合は、拒否とみなさない")
        fun lockClosesConsent() {
            phone.startCall()
            phone.screen.lock()
            phone.screen.deny()
            assertEquals(inCall(ScreenReason.SCREEN_LOCKED), phone.state)
            phone.screen.unlock()
            assertEquals(2, phone.screen.requests)
        }

        @Test
        @DisplayName("親が拒否した後は、ロックを解除しても確認画面を表示しない")
        fun unlockAfterDenial() {
            phone.startCall()
            phone.screen.deny()
            phone.screen.lock()
            phone.screen.unlock()
            assertEquals(1, phone.screen.requests)
            assertEquals(inCall(ScreenReason.DENIED), phone.state)
        }

        @Test
        @DisplayName("ロックしても停止しない端末(Android 14 以前)では、共有を継続する")
        fun keepsSharingWhileLocked() {
            phone.startCall()
            phone.screen.allow()
            phone.screen.lock(stopsCapture = false)
            phone.screen.unlock()
            assertEquals(inCall(null), phone.state)
            assertTrue(phone.rtc.screenEnabled)
            assertEquals(1, phone.screen.requests)
        }

        @Test
        @DisplayName("通話が終了すると、理由にかかわらず画面の取得を停止し、確認画面を閉じる")
        fun stopsWithCall() {
            val endings = listOf<Phone.() -> Unit>(
                { session.end() },
                { session.close() },
                { socket.deliver(ended(EndReason.ENDED_BY_VIEWER)) },
                { socket.deliver(ended(EndReason.VIEWER_RESTARTED)) },
                { socket.closeByServer(CLOSE_REPLACED) },
                { socket.closeByServer(CLOSE_REVOKED) },
            )
            for (end in endings) {
                for (allowed in listOf(true, false)) {
                    val phone = Phone()
                    phone.startCall()
                    if (allowed) phone.screen.allow()
                    phone.end()
                    assertFalse(phone.screen.active)
                    assertFalse(phone.screen.capturing)
                    assertFalse(phone.screen.consentVisible)
                }
            }
        }

        @Test
        @DisplayName("WebSocket の切断中に状態が変わった場合は、再接続後に最新の状態だけを送信する")
        fun resendsLatestState() {
            phone.startCall()
            phone.socket.fail()
            phone.screen.allow()
            phone.screen.stopByUser()
            phone.loop.advance(700)
            phone.socket.accept()
            assertEquals(listOf(screenOff(ScreenReason.STOPPED_BY_DEVICE)), screenStates())

            requestByViewer()
            phone.screen.allow()
            phone.socket.fail()
            phone.loop.advance(700)
            phone.socket.accept()
            assertEquals(sharing, screenStates().last())
            assertTrue(phone.rtc.screenEnabled)
        }

        @Test
        @DisplayName("WebSocket の切断中にロックが解除された場合も、確認画面を表示する")
        fun unlocksWhileDisconnected() {
            phone.startCall()
            phone.screen.allow()
            phone.socket.fail()
            phone.screen.lock()
            phone.screen.unlock()
            phone.screen.allow()
            phone.loop.advance(700)
            phone.socket.accept()
            assertEquals(listOf(sharing), screenStates())
        }

        @Test
        @DisplayName("子がページを開き直すと取得を停止し、新しい通話で確認画面をもう一度表示する")
        fun viewerReloads() {
            phone.startCall()
            phone.session.setVisible(false)
            phone.screen.allow()
            phone.socket.deliver(ended(EndReason.VIEWER_RESTARTED))
            assertFalse(phone.screen.capturing)
            phone.socket.deliver(presence(standby = true))
            phone.beginCall("c-2")
            phone.socket.take()
            phone.connectIce()
            assertEquals(2, phone.screen.requests)
            phone.screen.allow()
            assertTrue(phone.rtc.screenEnabled)
            assertEquals(ScreenState("c-2", ScreenSharing.SHARING, null), phone.socket.take().last())
        }

        @Test
        @DisplayName("アプリの表示と非表示を切り替えても、共有を継続する")
        fun visibility() {
            phone.startCall()
            phone.screen.allow()
            phone.session.setVisible(false)
            phone.open()
            assertEquals(inCall(null), phone.state)
            assertEquals(1, phone.screen.requests)
        }

        @Test
        @DisplayName("アプリのプロセスが再起動した場合は、新しい通話で確認画面をもう一度表示する")
        fun relaunch() {
            phone.startCall()
            phone.screen.allow()
            phone.relaunch()
            phone.socket.accept()
            phone.socket.deliver(presence(standby = true))
            phone.beginCall("c-2")
            phone.connectIce()
            assertEquals(1, phone.screen.requests)
            phone.screen.allow()
            assertEquals(inCall(null), phone.state)
        }
    }

    @Nested
    @DisplayName("終了")
    inner class Ending {
        @Test
        @DisplayName("子が終了した後にもう一度待機すると、再び発信する")
        fun startsAgain() {
            phone.startCall()
            phone.socket.deliver(ended(EndReason.ENDED_BY_VIEWER))
            assertFalse(phone.audio.active)
            assertTrue(phone.rtc.closed)
            phone.socket.deliver(presence(standby = false))
            assertEquals(SessionState.Waiting("太郎", busy = false), phone.state)
            phone.socket.take()

            phone.socket.deliver(presence(standby = true))
            assertEquals(listOf(CallStart), phone.socket.take())
            phone.beginCall("c-2")
            assertEquals(2, phone.rtcs.size)
            assertTrue(phone.audio.active)
        }

        @Test
        @DisplayName("親が終了すると、応答を待たずに音声を停止し、終了の通知が届くまで発信しない")
        fun endsByParent() {
            phone.startCall()
            phone.socket.take()
            phone.session.end()
            phone.session.end()
            assertFalse(phone.audio.active)
            assertTrue(phone.rtc.closed)
            assertEquals(SessionState.Ending, phone.state)
            phone.socket.deliver(presence(standby = true))
            assertEquals(listOf(CallEnd("c-1")), phone.socket.take())

            phone.socket.deliver(ended(EndReason.ENDED_BY_DEVICE))
            phone.socket.deliver(presence(standby = false))
            assertEquals(SessionState.Waiting("太郎", busy = false), phone.state)
        }

        @Test
        @DisplayName("親の終了と同時に子がページを開き直した場合は、もう一度待機するまで発信しない")
        fun endsWhileViewerReloads() {
            for (reason in listOf(EndReason.VIEWER_RESTARTED, EndReason.CONNECTION_LOST, EndReason.CONNECT_TIMEOUT)) {
                phone = Phone()
                phone.startCall()
                phone.session.end()
                phone.socket.take()
                phone.socket.deliver(ended(reason))
                phone.socket.deliver(presence(standby = true))
                assertEquals(emptyList<Any>(), phone.socket.take())
                assertEquals(SessionState.Ended, phone.state)

                phone.socket.deliver(presence(standby = false))
                assertEquals(SessionState.Waiting("太郎", busy = false), phone.state)
                phone.socket.deliver(presence(standby = true))
                assertEquals(listOf(CallStart), phone.socket.take())
            }
        }

        @Test
        @DisplayName("親が終了した後に別の子が待機中の場合は、アプリを開き直すまで発信しない")
        fun waitsForReopening() {
            phone.startCall()
            phone.session.end()
            phone.socket.deliver(ended(EndReason.ENDED_BY_DEVICE))
            phone.socket.take()
            phone.socket.deliver(ViewerPresence(standby = true, "花子", busy = false))
            assertEquals(SessionState.Ended, phone.state)

            // 設定の変更と再接続では、発信しない。
            phone.session.setMissing(setOf(MissingItem.OVERLAY))
            phone.socket.fail()
            phone.loop.advance(700)
            phone.socket.accept()
            phone.socket.deliver(ViewerPresence(standby = true, "花子", busy = false))
            assertEquals(0, phone.sockets.sumOf { socket -> socket.take().count { it is CallStart } })
            assertEquals(SessionState.Ended, phone.state)

            phone.session.setVisible(false)
            assertEquals(SessionState.Closed, phone.state)
            phone.connect()
            assertEquals(1, phone.socket.take().count { it is CallStart })
        }

        @Test
        @DisplayName("アプリが背面にある場合は、通話の終了後に接続も終了する")
        fun disconnectsInBackground() {
            phone.startCall()
            phone.session.setVisible(false)
            assertEquals(inCall, phone.state)
            phone.socket.deliver(ended(EndReason.ENDED_BY_VIEWER))
            assertEquals(SessionState.Closed, phone.state)
            assertEquals(1000, phone.socket.closeCode)
            assertFalse(phone.loop.hasPendingTasks)
        }

        @Test
        @DisplayName("通知の「終了」を背面で押すと、終了を送信してから接続を終了する")
        fun endsInBackground() {
            phone.startCall()
            phone.session.setVisible(false)
            phone.socket.take()
            phone.session.end()
            assertEquals(listOf(CallEnd("c-1")), phone.socket.take())
            assertEquals(SessionState.Closed, phone.state)
            assertEquals(1000, phone.socket.closeCode)
        }

        @Test
        @DisplayName("通話していないときにアプリを閉じると、接続を終了する")
        fun closesWhileWaiting() {
            phone.connect(standby = false)
            phone.session.setVisible(false)
            assertEquals(SessionState.Closed, phone.state)
            assertEquals(1000, phone.socket.closeCode)
            assertFalse(phone.loop.hasPendingTasks)
        }

        @Test
        @DisplayName("端末を登録し直すと、通話を終了してから接続を終了する")
        fun closesDuringCall() {
            phone.startCall()
            phone.socket.take()
            phone.session.close()
            assertEquals(listOf(CallEnd("c-1")), phone.socket.take())
            assertEquals(SessionState.Closed, phone.state)
            assertFalse(phone.audio.active)
            assertTrue(phone.rtc.closed)
            assertEquals(1000, phone.socket.closeCode)
            assertFalse(phone.loop.hasPendingTasks)
        }

        @Test
        @DisplayName("発信の途中で端末を登録し直すと、応答を待たずに接続を終了する")
        fun closesWhileStarting() {
            phone.connect()
            phone.session.close()
            assertEquals(SessionState.Closed, phone.state)
            assertEquals(1000, phone.socket.closeCode)
            assertFalse(phone.loop.hasPendingTasks)
        }
    }

    /** 終了の通知を受けた場合と、端末の回線が切断されて通知を受信できない場合の両方を確認する。 */
    @Nested
    @DisplayName("時間制限")
    inner class TimeLimits {
        private fun assertStopped() {
            assertFalse(phone.state.isCallActive, "サービスと自動ロックの防止を終了する")
            assertMediaStopped()
        }

        private fun assertMediaStopped() {
            assertFalse(phone.audio.active)
            assertFalse(phone.screen.active)
            assertFalse(phone.screen.capturing)
            assertTrue(phone.rtcs.all { it.closed })
        }

        private fun loseIce() {
            phone.rtc.changeState(RtcConnection.State.DISCONNECTED)
            phone.loop.advance()
        }

        /** 端末の回線を切断する。再接続は [advanceOffline] で失敗させる。 */
        private fun goOffline() {
            phone.socket.fail()
            loseIce()
        }

        private fun advanceOffline(seconds: Int) = repeat(seconds) {
            phone.loop.advance(1_000)
            phone.socket.fail()
        }

        /** サーバーとの接続を維持したまま、時間を進める。 */
        private fun advanceOnline(seconds: Int) = repeat(seconds) {
            phone.loop.advance(1_000)
            phone.socket.deliver(PONG)
        }

        @Test
        @DisplayName("継続の確認や上限時間による終了の通知を背面で受けると、すべて停止して接続も終了する")
        fun endsByServer() {
            for ((index, reason) in listOf(EndReason.CONFIRM_TIMEOUT, EndReason.MAX_DURATION).withIndex()) {
                val id = "c-$index"
                phone.startCall(id)
                phone.screen.allow()
                phone.session.setVisible(false)
                phone.socket.deliver(ended(reason, id))
                assertStopped()
                assertEquals(SessionState.Closed, phone.state)
                assertEquals(1000, phone.socket.closeCode)
                assertFalse(phone.loop.hasPendingTasks)
            }
        }

        /** 子の古い接続がサーバーに残っている場合は、子がページを開き直しても、通話を時間制限で終了するまで発信できない。 */
        @Test
        @DisplayName("子と接続できずに背面で終了した場合は、音声と画面の取得を停止してから待機の通知を待ち、子が待機中であれば発信する")
        fun waitsForViewerInBackground() {
            for (reason in listOf(EndReason.CONNECTION_LOST, EndReason.CONNECT_TIMEOUT)) {
                for (standby in listOf(true, false)) {
                    phone = Phone()
                    phone.startCall()
                    phone.screen.allow()
                    phone.session.setVisible(false)
                    phone.socket.take()
                    phone.socket.deliver(ended(reason))
                    assertMediaStopped()
                    // フォアグラウンドサービスは背面から開始できないため、終了させない。
                    assertTrue(phone.state.isCallActive)
                    phone.socket.deliver(presence(standby))
                    if (standby) {
                        assertEquals(listOf(CallStart), phone.socket.take())
                        phone.beginCall("c-2")
                        phone.connectIce()
                        assertEquals(inCall, phone.state)
                    } else {
                        assertStopped()
                        assertEquals(SessionState.Closed, phone.state)
                        assertEquals(1000, phone.socket.closeCode)
                        assertFalse(phone.loop.hasPendingTasks)
                    }
                }
            }
        }

        @Test
        @DisplayName("端末がサーバーより先に終了した場合も、背面で待機の通知を待つ。届かない場合は30秒で接続を終了する")
        fun waitsForServerInBackground() {
            for (notified in listOf(true, false)) {
                phone = Phone()
                phone.startCall()
                phone.session.setVisible(false)
                loseIce()
                advanceOnline(60)
                assertMediaStopped()
                assertTrue(phone.state.isCallActive)
                phone.socket.take()
                if (notified) {
                    phone.loop.advance(1_000)
                    phone.socket.deliver(ended(EndReason.CONNECTION_LOST))
                    assertTrue(phone.state.isCallActive)
                    phone.socket.deliver(presence(standby = true))
                    assertEquals(listOf(CallStart), phone.socket.take())
                } else {
                    advanceOnline(30)
                    assertStopped()
                    assertEquals(SessionState.Closed, phone.state)
                    assertFalse(phone.loop.hasPendingTasks)
                }
            }
        }

        @Test
        @DisplayName("端末の回線が60秒間切断されると、通知を受信できなくても、背面での共有と通話を終了する")
        fun endsOfflineInBackground() {
            phone.startCall()
            phone.screen.allow()
            phone.session.setVisible(false)
            goOffline()
            advanceOffline(59)
            assertTrue(phone.screen.capturing)
            assertTrue(phone.audio.active)
            advanceOffline(1)
            assertStopped()
            assertEquals(SessionState.Closed, phone.state)

            // 背面では接続し直さない。アプリを開き直すと、前の通話を引き継がずに発信する。
            phone.session.onNetworkChange()
            assertFalse(phone.loop.hasPendingTasks)
            phone.connect()
            assertEquals(listOf(statusOk, CallStart), phone.socket.take())
        }

        @Test
        @DisplayName("アプリの画面を表示している場合は、終了後も再接続を続け、子が待機すると発信する")
        fun reconnectsAfterTimeout() {
            phone.startCall()
            goOffline()
            advanceOffline(60)
            assertStopped()
            assertEquals(SessionState.Offline, phone.state)

            phone.session.onNetworkAvailable()
            phone.socket.accept()
            phone.socket.deliver(presence(standby = false))
            assertEquals(listOf(statusOk), phone.socket.take())
            assertEquals(SessionState.Waiting("太郎", busy = false), phone.state)
            phone.socket.deliver(presence(standby = true))
            assertEquals(listOf(CallStart), phone.socket.take())
        }

        @Test
        @DisplayName("サーバーが終了を検知する前に回線が復帰した場合は、新しい通話に置き換える")
        fun replacesCallAfterTimeout() {
            phone.startCall()
            goOffline()
            advanceOffline(60)
            phone.session.onNetworkAvailable()
            phone.socket.accept()
            phone.socket.deliver(presence(standby = true))
            assertEquals(listOf(statusOk, CallStart), phone.socket.take())
            phone.beginCall("c-2")
            phone.connectIce()
            assertEquals(inCall, phone.state)
            assertEquals(2, phone.screen.requests)
        }

        @Test
        @DisplayName("サーバーに接続している場合は、端末で終了した後に届いた終了の通知を無視する")
        fun endsBeforeServer() {
            phone.startCall()
            loseIce()
            advanceOnline(60)
            assertMediaStopped()
            phone.socket.take()
            phone.socket.deliver(ended(EndReason.CONNECTION_LOST))
            phone.socket.deliver(presence(standby = false))
            assertEquals(emptyList<Any>(), phone.socket.take())
            assertStopped()
            assertEquals(SessionState.Waiting("太郎", busy = false), phone.state)
        }

        @Test
        @DisplayName("60秒以内に復帰した場合は通話を続け、次の切断からもう一度60秒を計測する")
        fun resetsLimitAfterRecovery() {
            phone.startCall()
            phone.socket.fail()
            repeat(3) {
                loseIce()
                advanceOffline(59)
                phone.connectIce()
            }
            advanceOffline(120)
            assertEquals(inCall, phone.state, "WebSocket だけの切断では、通話を継続する")

            loseIce()
            advanceOffline(30)
            // 切断中に状態が変わっても、計測をやり直さない。
            phone.rtc.changeState(RtcConnection.State.FAILED)
            advanceOffline(29)
            assertTrue(phone.state.isCallActive)
            advanceOffline(1)
            assertStopped()
        }

        @Test
        @DisplayName("最初の接続が完了しない場合は、途中で失敗しても、開始から30秒で終了する")
        fun connectTimeout() {
            phone.connect()
            phone.beginCall("c-1")
            phone.socket.deliver(answer("a"))
            phone.session.setVisible(false)
            phone.socket.fail()
            advanceOffline(20)
            phone.rtc.changeState(RtcConnection.State.FAILED)
            advanceOffline(9)
            assertTrue(phone.state.isCallActive)
            advanceOffline(1)
            assertStopped()
            assertEquals(SessionState.Closed, phone.state)
            assertFalse(phone.loop.hasPendingTasks)
        }

        @Test
        @DisplayName("子のページの開き直しを背面で待つ間に回線が切断された場合も、30秒で終了する")
        fun offlineWhileRestarting() {
            phone.startCall()
            phone.session.setVisible(false)
            phone.socket.deliver(ended(EndReason.VIEWER_RESTARTED))
            phone.socket.fail()
            advanceOffline(29)
            assertTrue(phone.state.isCallActive)
            advanceOffline(1)
            assertStopped()
            assertEquals(SessionState.Closed, phone.state)
        }

        @Test
        @DisplayName("切断中に親が終了した場合は、60秒を待たずに停止し、復帰後に終了を送信する")
        fun endsWhileOffline() {
            phone.startCall()
            goOffline()
            phone.session.end()
            assertStopped()
            advanceOffline(65)
            phone.session.onNetworkAvailable()
            phone.socket.accept()
            assertEquals(listOf(statusOk, CallResume("c-1"), CallEnd("c-1")), phone.socket.take())
        }
    }

    @Nested
    @DisplayName("回線の切り替え")
    inner class NetworkChange {
        private fun offers() = phone.socket.take().filterIsInstance<RtcOffer>().map { it.sdp }

        /** 最初の offer と answer の交換が完了した状態まで進める。 */
        private fun startCall() {
            phone.startCall()
            phone.socket.deliver(answer("a"))
            phone.socket.take()
        }

        @Test
        @DisplayName("切断を待たずに WebSocket を接続し直し、復帰の後に ICE restart の offer と candidate を送信する")
        fun restartsAfterResume() {
            startCall()
            val old = phone.socket
            phone.session.onNetworkChange()
            assertTrue(old.cancelled)
            assertNotSame(old, phone.socket)
            phone.loop.advance()
            assertEquals(listOf(false, true), phone.rtc.offers)
            phone.rtc.gather(candidate("new"))
            phone.loop.advance()
            assertEquals(inCall, phone.state, "切断が検知されるまでは、通話中の表示を続ける")

            phone.socket.accept()
            assertEquals(
                listOf(
                    statusOk, CallResume("c-1"), CallState("c-1", IceState.CONNECTED),
                    screenOff(ScreenReason.REQUESTING), audioState(), RtcOffer("c-1", "offer-2"),
                    RtcIce("c-1", candidate("new")),
                ),
                phone.socket.take(),
            )
            phone.socket.deliver(answer("b"))
            assertEquals(2, phone.rtc.answers.size)
            phone.loop.advance(5_000)
            assertEquals(emptyList<Any>(), phone.socket.take())
        }

        @Test
        @DisplayName("切り替え前の接続の終了は無視する")
        fun ignoresOldSocket() {
            startCall()
            val old = phone.socket
            phone.session.onNetworkChange()
            phone.socket.accept()
            old.fail()
            old.closeByServer(CLOSE_REPLACED)
            assertEquals(inCall, phone.state)
            assertEquals(2, phone.sockets.size)
        }

        @Test
        @DisplayName("短時間に連続して切り替わった場合は、交換中の offer の完了後に、ICE restart を1回だけ行う")
        fun repeatedChanges() {
            startCall()
            repeat(3) { phone.session.onNetworkChange() }
            phone.loop.advance()
            assertEquals(4, phone.sockets.size)
            assertTrue(phone.sockets.dropLast(1).all { it.cancelled })
            phone.socket.accept()
            assertEquals(listOf("offer-2"), offers())
            phone.socket.deliver(answer("b"))
            phone.loop.advance()
            assertEquals(listOf("offer-3"), offers())
            phone.socket.deliver(answer("c"))
            assertEquals(listOf(false, true, true), phone.rtc.offers)
            assertEquals(3, phone.rtc.answers.size)
            assertEquals(emptyList<Any>(), offers())
        }

        @Test
        @DisplayName("再送した offer に対する2件目の answer を、ICE restart の answer とみなさない")
        fun ignoresStaleAnswer() {
            phone.connect()
            phone.beginCall("c-1")
            phone.session.onNetworkChange()
            phone.socket.accept()
            assertEquals(listOf("offer-1"), offers())
            phone.loop.advance(5_000)
            assertEquals(listOf("offer-1"), offers())

            phone.socket.deliver(answer("a"))
            phone.loop.advance()
            assertEquals(listOf("offer-2"), offers())
            phone.socket.deliver(answer("a"))
            assertEquals(1, phone.rtc.answers.size)
            // answer が届いていないため、offer の再送を続ける。
            phone.loop.advance(5_000)
            assertEquals(listOf("offer-2"), offers())
            phone.socket.deliver(answer("b"))
            assertEquals(2, phone.rtc.answers.size)
        }

        @Test
        @DisplayName("切断の検知の後に切り替わっても、60秒の制限時間を延長しない")
        fun keepsTimeLimit() {
            startCall()
            phone.rtc.changeState(RtcConnection.State.DISCONNECTED)
            phone.loop.advance(50_000)
            phone.session.onNetworkChange()
            phone.loop.advance(9_999)
            assertTrue(phone.state.isCallActive)
            phone.loop.advance(1)
            assertFalse(phone.state.isCallActive)
        }

        @Test
        @DisplayName("切断中に FAILED になり、その後に別の回線に接続した場合も、新しい回線で ICE restart を行う")
        fun changesAfterFailure() {
            startCall()
            phone.socket.fail()
            phone.rtc.changeState(RtcConnection.State.DISCONNECTED)
            phone.rtc.changeState(RtcConnection.State.FAILED)
            phone.loop.advance()
            assertEquals(listOf(false, true), phone.rtc.offers)
            phone.session.onNetworkChange()
            phone.socket.accept()
            assertEquals(listOf("offer-2"), offers())
            phone.socket.deliver(answer("b"))
            phone.loop.advance()
            assertEquals(listOf("offer-3"), offers())
        }

        @Test
        @DisplayName("現在の回線の通知(コールバックの登録の直後など)では、接続し直さない")
        fun ignoresCurrentNetwork() {
            startCall()
            phone.session.onNetworkAvailable()
            phone.loop.advance()
            assertEquals(1, phone.sockets.size)
            assertEquals(listOf(false), phone.rtc.offers)
        }

        @Test
        @DisplayName("待機中は、通信できない状態と表示せずに接続し直す")
        fun whileWaiting() {
            phone.connect(standby = false)
            phone.states.clear()
            phone.session.onNetworkChange()
            assertEquals(listOf<SessionState>(SessionState.Connecting), phone.states)
            phone.socket.accept()
            phone.socket.deliver(presence(standby = true))
            assertEquals(listOf(statusOk, CallStart), phone.socket.take())
        }

        @Test
        @DisplayName("発信の途中で切り替わった場合は、再接続後に発信し直す")
        fun whileStarting() {
            phone.connect()
            phone.session.onNetworkChange()
            assertEquals(SessionState.Starting("太郎"), phone.state)
            phone.socket.accept()
            phone.socket.deliver(presence(standby = true))
            assertEquals(listOf(statusOk, CallStart), phone.socket.take())
        }

        @Test
        @DisplayName("親が終了した後に切り替わった場合は、終了だけを送信する")
        fun whileEnding() {
            startCall()
            phone.socket.fail()
            phone.session.end()
            phone.session.onNetworkChange()
            phone.socket.accept()
            assertEquals(listOf(statusOk, CallResume("c-1"), CallEnd("c-1")), phone.socket.take())
            assertEquals(listOf(false), phone.rtc.offers)
        }

        @Test
        @DisplayName("アプリを開いていない場合は、接続しない")
        fun whileClosed() {
            phone.session.onNetworkChange()
            assertTrue(phone.sockets.isEmpty())
            phone.connect(standby = false)
            phone.session.setVisible(false)
            phone.session.onNetworkChange()
            assertEquals(1, phone.sockets.size)
        }
    }

    @Nested
    @DisplayName("WebSocket の切断と再接続")
    inner class Reconnecting {
        @Test
        @DisplayName("通話を続けたまま再接続し、call.resume に続けて最新の状態を送信する")
        fun resumes() {
            phone.startCall()
            phone.socket.deliver(RtcAnswer("c-1", "answer-1"))
            phone.socket.fail()
            assertEquals(inCall, phone.state)
            phone.audio.pressVolumeKey(50)
            phone.rtc.gather(candidate("late"))
            phone.loop.advance(700)

            phone.socket.accept()
            assertEquals(
                listOf(
                    statusOk, CallResume("c-1"), CallState("c-1", IceState.CONNECTED),
                    screenOff(ScreenReason.REQUESTING), audioState(50), RtcIce("c-1", candidate("late")),
                ),
                phone.socket.take(),
            )
            phone.socket.deliver(presence(standby = true))
            assertEquals(emptyList<Any>(), phone.socket.take())
            assertFalse(phone.rtc.closed)
        }

        @Test
        @DisplayName("answer を受信する前に切断された場合は、再接続後すぐに offer を再送する")
        fun resendsOfferAfterResume() {
            phone.connect()
            phone.beginCall("c-1")
            phone.socket.fail()
            phone.loop.advance(700)
            phone.socket.accept()
            assertEquals(
                listOf(statusOk, CallResume("c-1"), screenOff, audioState(), RtcOffer("c-1", "offer-1")),
                phone.socket.take(),
            )
        }

        @Test
        @DisplayName("切断中に通話が終了していた場合は、待機中の子に発信し直す")
        fun restartsEndedCall() {
            phone.startCall()
            phone.socket.fail()
            phone.loop.advance(700)
            phone.socket.accept()
            phone.socket.deliver(presence(standby = true))
            phone.socket.take()
            phone.socket.deliver(ended(EndReason.ENDED_BY_VIEWER))
            phone.socket.deliver(presence(standby = true))
            assertEquals(listOf(CallStart), phone.socket.take())
            assertTrue(phone.rtcs.first().closed)
        }

        @Test
        @DisplayName("30秒ごとに死活確認を送信し、10秒以内に応答がない場合は接続し直す")
        fun pings() {
            phone.connect(standby = false)
            val first = phone.socket
            phone.loop.advance(30_000)
            assertEquals(1, first.pings)
            phone.loop.advance(9_000)
            first.deliver(PONG)
            phone.loop.advance(21_000)
            assertEquals(2, first.pings)
            assertFalse(first.cancelled)
            phone.loop.advance(10_000)
            assertTrue(first.cancelled)
            phone.loop.advance(700)
            assertNotSame(first, phone.socket)
        }

        @Test
        @DisplayName("15秒以内に接続が完了しない場合は、接続し直す")
        fun openTimeout() {
            phone.open()
            phone.loop.advance(15_000)
            assertTrue(phone.socket.cancelled)
            assertEquals(SessionState.Offline, phone.state)
            phone.loop.advance(700)
            assertEquals(2, phone.sockets.size)
        }

        @Test
        @DisplayName("接続に失敗している間は、間隔を広げながら再接続する")
        fun backsOff() {
            phone.open()
            repeat(10) {
                phone.socket.fail()
                phone.loop.advance(12_500)
            }
            assertEquals(11, phone.sockets.size)
            // 間隔は最大10秒(±25%)のため、7.5秒未満では再接続しない。
            phone.socket.fail()
            phone.loop.advance(7_400)
            assertEquals(11, phone.sockets.size)
            assertEquals(SessionState.Offline, phone.state)

            phone.session.onNetworkAvailable()
            assertEquals(12, phone.sockets.size)
            phone.loop.advance(12_500)
            assertEquals(12, phone.sockets.size)
        }

        @Test
        @DisplayName("接続後の切断では、再接続に失敗するまで通信できない状態と表示しない")
        fun shortDisconnection() {
            phone.connect(standby = false)
            phone.socket.fail()
            assertEquals(SessionState.Connecting, phone.state)
            phone.loop.advance(700)
            phone.socket.fail()
            assertEquals(SessionState.Offline, phone.state)
        }

        @Test
        @DisplayName("終了コード 4001 では再接続せず、アプリを開き直したときに接続する")
        fun replaced() {
            phone.startCall()
            phone.socket.closeByServer(CLOSE_REPLACED)
            assertEquals(SessionState.Stopped(StopReason.REPLACED), phone.state)
            assertFalse(phone.audio.active)
            assertFalse(phone.loop.hasPendingTasks)
            phone.session.onNetworkAvailable()
            assertEquals(1, phone.sockets.size)

            phone.session.setVisible(false)
            phone.open()
            assertEquals(2, phone.sockets.size)
            assertEquals(SessionState.Connecting, phone.state)
        }

        @Test
        @DisplayName("登録の解除(4403、または接続時の 401)では再接続しない")
        fun revoked() {
            phone.connect(standby = false)
            phone.socket.closeByServer(CLOSE_REVOKED)
            assertEquals(SessionState.Stopped(StopReason.REVOKED), phone.state)
            assertFalse(phone.loop.hasPendingTasks)

            phone.relaunch()
            phone.socket.fail(status = 401)
            assertEquals(SessionState.Stopped(StopReason.REVOKED), phone.state)
            assertFalse(phone.loop.hasPendingTasks)
        }

        @Test
        @DisplayName("サーバーの一時的なエラーでは再接続する")
        fun serverError() {
            phone.open()
            phone.socket.fail(status = 503)
            phone.loop.advance(700)
            phone.socket.accept()
            phone.socket.closeByServer(1012)
            phone.loop.advance(700)
            assertEquals(3, phone.sockets.size)
        }
    }

    @Nested
    @DisplayName("切断とアプリの開き直しの組み合わせ")
    inner class Combinations {
        @Test
        @DisplayName("通話中にアプリのプロセスが再起動した場合は、call.start で新しい通話を始める")
        fun relaunch() {
            phone.startCall()
            phone.relaunch()
            phone.socket.accept()
            phone.socket.deliver(presence(standby = true))
            assertEquals(listOf(statusOk, CallStart), phone.socket.take())
            phone.beginCall("c-2")
            phone.connectIce()
            assertEquals(inCall, phone.state)
        }

        @Test
        @DisplayName("切断中にアプリのプロセスが再起動し、最初の接続にも失敗した場合")
        fun relaunchWhileDisconnected() {
            phone.startCall()
            phone.socket.fail()
            phone.relaunch()
            phone.socket.fail()
            assertEquals(SessionState.Offline, phone.state)
            phone.loop.advance(700)
            phone.socket.accept()
            phone.socket.deliver(presence(standby = true))
            assertEquals(listOf(statusOk, CallStart), phone.socket.take())
        }

        @Test
        @DisplayName("通話中の切断と、画面の表示の切り替えが重なっても、同じ通話に復帰する")
        fun visibilityWhileDisconnected() {
            phone.startCall()
            phone.socket.fail()
            phone.session.setVisible(false)
            assertEquals(inCall, phone.state)
            phone.session.setVisible(true)
            assertEquals(2, phone.sockets.size)
            phone.loop.advance(700)
            assertEquals(2, phone.sockets.size)
            phone.socket.accept()
            assertEquals(CallResume("c-1"), phone.socket.take()[1])
        }

        @Test
        @DisplayName("再接続の後に届いた、古い接続の終了コード 4001 では停止しない")
        fun lateReplacedCode() {
            phone.startCall()
            val old = phone.socket
            phone.loop.advance(40_000)
            assertTrue(old.cancelled)
            phone.loop.advance(700)
            phone.socket.accept()
            old.closeByServer(CLOSE_REPLACED)
            assertEquals(inCall, phone.state)
            assertEquals(CallResume("c-1"), phone.socket.take()[1])
        }

        @Test
        @DisplayName("アプリを閉じて開き直した場合に、前の接続の 4001 では停止しない")
        fun lateReplacedCodeAfterReopening() {
            phone.connect(standby = false)
            val old = phone.socket
            phone.session.setVisible(false)
            phone.open()
            phone.socket.accept()
            old.closeByServer(CLOSE_REPLACED)
            phone.socket.deliver(presence(standby = true))
            assertEquals(listOf(statusOk, CallStart), phone.socket.take())
        }

        @Test
        @DisplayName("call.start の応答を受信する前に切断された場合は、再接続後に発信し直す")
        fun disconnectedWhileStarting() {
            phone.connect()
            phone.socket.fail()
            assertEquals(SessionState.Starting("太郎"), phone.state)
            phone.loop.advance(700)
            phone.socket.accept()
            phone.socket.deliver(presence(standby = true))
            assertEquals(listOf(statusOk, CallStart), phone.socket.take())
            phone.beginCall("c-2")
            assertEquals(SessionState.InCall("太郎", connected = null, ScreenReason.NOT_STARTED), phone.state)
        }

        @Test
        @DisplayName("発信中に切断され、再接続後に子が待機していない場合は待つ")
        fun viewerLeftWhileStarting() {
            phone.connect()
            phone.socket.fail()
            phone.loop.advance(700)
            phone.socket.accept()
            phone.socket.deliver(presence(standby = false))
            assertEquals(SessionState.Waiting("太郎", busy = false), phone.state)
        }

        @Test
        @DisplayName("アプリが背面にある間に子がページを再読み込みすると、通話を続ける状態のまま発信し直す")
        fun viewerReloadsInBackground() {
            phone.startCall()
            phone.session.setVisible(false)
            phone.socket.take()
            phone.states.clear()
            phone.socket.deliver(ended(EndReason.VIEWER_RESTARTED))
            phone.socket.deliver(presence(standby = true))
            assertEquals(listOf(CallStart), phone.socket.take())
            phone.beginCall("c-2")
            // フォアグラウンドサービスは背面から開始できないため、終了させない。
            assertTrue(phone.states.isNotEmpty() && phone.states.all { it.isCallActive })
        }

        @Test
        @DisplayName("背面での切断中に子がページを再読み込みした場合も、再接続後に発信し直す")
        fun viewerReloadsWhileDisconnectedInBackground() {
            phone.startCall()
            phone.session.setVisible(false)
            phone.states.clear()
            phone.socket.fail()
            phone.loop.advance(700)
            phone.socket.accept()
            phone.socket.deliver(presence(standby = true))
            phone.socket.take()
            phone.socket.deliver(ended(EndReason.VIEWER_RESTARTED))
            phone.socket.deliver(presence(standby = true))
            assertEquals(listOf(CallStart), phone.socket.take())
            assertTrue(phone.states.all { it.isCallActive })
        }

        @Test
        @DisplayName("背面で発信し直す前に子が待機を解除した場合は、接続を終了する")
        fun viewerLeavesAfterReload() {
            phone.startCall()
            phone.session.setVisible(false)
            phone.socket.deliver(ended(EndReason.VIEWER_RESTARTED))
            phone.socket.deliver(presence(standby = false))
            assertEquals(SessionState.Closed, phone.state)
        }

        @Test
        @DisplayName("切断中に親が終了した場合は、再接続後に終了を送信し、発信し直さない")
        fun endsWhileDisconnected() {
            phone.startCall()
            phone.socket.fail()
            phone.session.end()
            assertFalse(phone.audio.active)
            phone.loop.advance(700)
            phone.socket.accept()
            phone.socket.deliver(presence(standby = true))
            assertEquals(listOf(statusOk, CallResume("c-1"), CallEnd("c-1")), phone.socket.take())
            phone.socket.deliver(ended(EndReason.ENDED_BY_DEVICE))
            phone.socket.deliver(presence(standby = false))
            assertEquals(SessionState.Waiting("太郎", busy = false), phone.state)
        }

        @Test
        @DisplayName("背面での切断中に親が終了した場合は、10秒以内に再接続できなければ接続を終了する")
        fun endsWhileDisconnectedInBackground() {
            phone.startCall()
            phone.session.setVisible(false)
            phone.socket.fail()
            phone.session.end()
            assertEquals(SessionState.Ending, phone.state)
            phone.loop.advance(700)
            phone.loop.advance(9_300)
            assertEquals(SessionState.Closed, phone.state)
            assertFalse(phone.loop.hasPendingTasks)

            // 開き直すと、前の通話の情報を引き継がずに発信する。
            phone.connect()
            assertEquals(listOf(statusOk, CallStart), phone.socket.take())
        }

        @Test
        @DisplayName("待機中の切断の間にアプリを閉じて開き直すと、すぐに接続する")
        fun reopensWhileRetrying() {
            phone.connect(standby = false)
            phone.socket.fail()
            phone.session.setVisible(false)
            assertFalse(phone.loop.hasPendingTasks)
            phone.open()
            assertEquals(2, phone.sockets.size)
            phone.socket.accept()
            phone.socket.deliver(presence(standby = true))
            assertEquals(1, phone.socket.take().count { it is CallStart })
        }

        @Test
        @DisplayName("通話が終了した後の切断と再接続では、前の通話に復帰しない")
        fun forgetsEndedCall() {
            phone.startCall()
            phone.socket.deliver(ended(EndReason.ENDED_BY_VIEWER))
            phone.socket.fail()
            phone.loop.advance(700)
            phone.socket.accept()
            assertEquals(emptyList<Any>(), phone.socket.take().filterIsInstance<CallMessage>())
        }
    }
}
