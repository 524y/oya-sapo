package app.oyasapo.ui

import android.os.Build
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import app.oyasapo.R
import app.oyasapo.call.protocol.MissingItem

/**
 * 不足している設定を、1つずつ案内する。
 *
 * マイク以外は、端末の制限で許可できない場合もあるため、後回しにして先へ進める。
 *
 * @param missing 不足している設定。設定画面から戻るたびに更新される。
 * @param onOpen 項目に対応する確認画面または設定画面を開く。
 * @param onComplete 案内する項目がなくなったときに呼び出す。
 */
@Composable
fun SetupScreen(
    missing: Set<MissingItem>,
    onOpen: (MissingItem) -> Unit,
    onOpenAppInfo: () -> Unit,
    onComplete: () -> Unit,
) {
    var postponed by rememberSaveable { mutableStateOf(emptyList<MissingItem>()) }
    val remaining = missing.sorted() - postponed.toSet()
    val item = remaining.firstOrNull()
    LaunchedEffect(item == null) { if (item == null) onComplete() }
    if (item == null) return

    FormScreen(stringResource(R.string.setup_title)) {
        Text(
            stringResource(item.title),
            Modifier.semantics { heading() },
            style = MaterialTheme.typography.titleLarge,
        )
        Text(stringResource(item.description))
        Button(onClick = { onOpen(item) }, modifier = Modifier.fillMaxWidth().heightIn(min = 56.dp)) {
            Text(stringResource(if (item.asksInDialog) R.string.setup_allow else R.string.setup_open_settings))
        }
        if (item == MissingItem.OVERLAY && Build.VERSION.SDK_INT >= Build.VERSION_CODES.VANILLA_ICE_CREAM) {
            Text(stringResource(R.string.setup_overlay_restricted))
            TextButton(onClick = onOpenAppInfo, modifier = Modifier.fillMaxWidth().heightIn(min = 56.dp)) {
                Text(stringResource(R.string.setup_open_app_info))
            }
        }
        if (item != MissingItem.MICROPHONE) {
            TextButton(onClick = { postponed += item }, modifier = Modifier.fillMaxWidth().heightIn(min = 56.dp)) {
                Text(stringResource(R.string.setup_postpone))
            }
        }
        MissingList(missing)
    }
}

/** 不足している設定の一覧 */
@Composable
fun MissingList(missing: Set<MissingItem>) {
    Text(
        missing.sorted().map { stringResource(it.title) }
            .joinToString("\n", prefix = stringResource(R.string.setup_missing) + "\n") { "・$it" },
    )
}

/** 権限の確認画面で許可できる項目。それ以外は設定画面で変更する。 */
private val MissingItem.asksInDialog: Boolean
    get() = this == MissingItem.MICROPHONE ||
        (this == MissingItem.NOTIFICATIONS && Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU)

private val MissingItem.title: Int
    get() = when (this) {
        MissingItem.MICROPHONE -> R.string.setup_microphone
        MissingItem.NOTIFICATIONS -> R.string.setup_notifications
        MissingItem.OVERLAY -> R.string.setup_overlay
        MissingItem.UNUSED_APP_RESTRICTIONS -> R.string.setup_unused_app
    }

private val MissingItem.description: Int
    get() = when (this) {
        MissingItem.MICROPHONE -> R.string.setup_microphone_description
        MissingItem.NOTIFICATIONS -> R.string.setup_notifications_description
        MissingItem.OVERLAY -> R.string.setup_overlay_description
        MissingItem.UNUSED_APP_RESTRICTIONS -> unusedAppDescription(Build.VERSION.SDK_INT)
    }

/** 制限を解除するスイッチの名前と位置は、Android のバージョンによって異なる。 */
internal fun unusedAppDescription(sdk: Int): Int = when {
    sdk >= Build.VERSION_CODES.TIRAMISU -> R.string.setup_unused_app_description
    sdk >= Build.VERSION_CODES.S -> R.string.setup_unused_app_description_android_12
    else -> R.string.setup_unused_app_description_android_11
}
