package app.oyasapo.ui

import android.content.res.Resources
import app.oyasapo.R
import app.oyasapo.call.SessionState
import app.oyasapo.call.StopReason
import app.oyasapo.call.protocol.ScreenReason

/** 親の端末に表示する状態の説明 */
fun SessionState.text(resources: Resources): String {
    fun withName(id: Int, name: String?) = resources.getString(
        id,
        if (name == null) resources.getString(R.string.viewer_name_unknown)
        else resources.getString(R.string.viewer_name, name),
    )
    return when (this) {
        SessionState.Closed, SessionState.Connecting -> resources.getString(R.string.status_connecting)
        SessionState.Offline -> resources.getString(R.string.status_offline)
        is SessionState.Waiting ->
            if (busy) resources.getString(R.string.status_busy) else withName(R.string.status_waiting, viewerName)
        is SessionState.Starting -> withName(R.string.status_starting, viewerName)
        is SessionState.InCall -> withName(
            when (connected) {
                null -> R.string.status_starting
                true -> when (screenOffReason) {
                    null -> R.string.status_sharing
                    ScreenReason.NOT_STARTED, ScreenReason.REQUESTING -> R.string.status_in_call
                    ScreenReason.DENIED, ScreenReason.STOPPED_BY_DEVICE, ScreenReason.SCREEN_LOCKED,
                    ScreenReason.STOPPED_BY_SYSTEM -> R.string.status_not_sharing
                }
                false -> R.string.status_reconnecting
            },
            peerName,
        )
        SessionState.Ending -> resources.getString(R.string.status_ending)
        SessionState.Ended -> resources.getString(R.string.status_ended)
        is SessionState.Stopped -> resources.getString(
            when (reason) {
                StopReason.REPLACED -> R.string.status_replaced
                StopReason.REVOKED -> R.string.status_revoked
            },
        )
    }
}

/** 通話中の通知に、相手の名前とともに表示する短い説明。折りたたまれた通知でも省略されない長さにする。 */
fun SessionState.InCall.shortText(resources: Resources): String = resources.getString(
    when (connected) {
        null -> R.string.status_connecting
        true -> if (screenOffReason == null) R.string.notification_sharing else R.string.notification_not_sharing
        false -> R.string.notification_reconnecting
    },
)
