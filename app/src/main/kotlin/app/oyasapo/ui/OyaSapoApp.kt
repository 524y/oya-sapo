package app.oyasapo.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonColors
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.LocalTextStyle
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.onLongClick
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.LineBreak
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.oyasapo.BuildConfig
import app.oyasapo.R
import app.oyasapo.call.PairingResult
import app.oyasapo.call.SessionState
import app.oyasapo.call.normalizePairingCode
import app.oyasapo.call.protocol.MAX_NAME_LENGTH
import app.oyasapo.call.protocol.MissingItem
import kotlinx.coroutines.launch

private enum class Screen { STATUS, SETTINGS, SETUP, PAIRING, LICENSES }

private const val PAIRING_CODE_LENGTH = 8

/**
 * @param deviceName 登録済みの端末名。登録していない場合は null。
 * @param missing 不足している設定
 * @param setupCompleted 初期設定の案内が完了している場合は true。
 * @param onOpenSetting 不足している設定に対応する、確認画面または設定画面を開く。
 * @param onPair ペアリングコードと端末名で、端末の登録またはサポートする人の追加を行う。成功した場合は null を返す。
 */
@Composable
fun OyaSapoApp(
    deviceName: String?,
    state: SessionState,
    missing: Set<MissingItem>,
    setupCompleted: Boolean,
    onEnd: () -> Unit,
    onAllowMicrophone: () -> Unit,
    onOpenSetting: (MissingItem) -> Unit,
    onOpenAppInfo: () -> Unit,
    onSetupComplete: () -> Unit,
    onPair: suspend (code: String, name: String) -> PairingResult.Failure?,
) {
    var screen by rememberSaveable { mutableStateOf(Screen.STATUS) }
    // 設定や初期設定の案内を開いている間に通話が始まった場合は、通話の画面を表示する。
    LaunchedEffect(state.isCallActive) { if (state.isCallActive) screen = Screen.STATUS }
    BackHandler(enabled = screen != Screen.STATUS) {
        screen = if (screen == Screen.LICENSES) Screen.SETTINGS else Screen.STATUS
    }

    when {
        screen == Screen.SETUP || (!setupCompleted && !state.isCallActive) -> SetupScreen(
            missing = missing,
            onOpen = onOpenSetting,
            onOpenAppInfo = onOpenAppInfo,
            onComplete = {
                onSetupComplete()
                screen = Screen.STATUS
            },
        )
        deviceName == null || screen == Screen.PAIRING -> PairingScreen(
            deviceName = deviceName,
            onPair = { code, name -> onPair(code, name).also { if (it == null) screen = Screen.STATUS } },
            onClose = if (deviceName == null) null else ({ screen = Screen.STATUS }),
        )
        screen == Screen.SETTINGS -> SettingsScreen(
            deviceName = deviceName,
            missing = missing,
            onOpenSetup = { screen = Screen.SETUP },
            onAddViewer = { screen = Screen.PAIRING },
            onOpenLicenses = { screen = Screen.LICENSES },
            onClose = { screen = Screen.STATUS },
        )
        screen == Screen.LICENSES -> LicensesScreen(onClose = { screen = Screen.SETTINGS })
        else -> StatusScreen(
            state = state,
            microphoneMissing = MissingItem.MICROPHONE in missing,
            onEnd = onEnd,
            onAllowMicrophone = onAllowMicrophone,
            onOpenSettings = { screen = Screen.SETTINGS },
        )
    }
}

/** 接続の状態だけを大きな文字で表示する。設定は、誤って開かないように長押しで開く。 */
@Composable
private fun StatusScreen(
    state: SessionState,
    microphoneMissing: Boolean,
    onEnd: () -> Unit,
    onAllowMicrophone: () -> Unit,
    onOpenSettings: () -> Unit,
) {
    val settingsLabel = stringResource(R.string.open_settings)
    val settingsGesture = if (state.isCallActive) Modifier else Modifier
        .pointerInput(onOpenSettings) { detectTapGestures(onLongPress = { onOpenSettings() }) }
        .semantics {
            onLongClick(settingsLabel) {
                onOpenSettings()
                true
            }
        }
    val needsMicrophone = microphoneMissing && state is SessionState.Waiting
    Column(Modifier.fillMaxSize().then(settingsGesture).safeDrawingPadding().padding(24.dp)) {
        Box(Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.Center) {
            Text(
                text = if (needsMicrophone) stringResource(R.string.status_microphone) else state.text(LocalResources.current),
                modifier = Modifier
                    .verticalScroll(rememberScrollState())
                    .semantics { liveRegion = LiveRegionMode.Polite },
                fontSize = 36.sp,
                lineHeight = 54.sp,
                fontWeight = FontWeight.Bold,
                textAlign = TextAlign.Center,
                // 語の途中で改行しない(Android 13 以降)。
                style = LocalTextStyle.current.copy(lineBreak = LineBreak.Heading),
            )
        }
        if (state is SessionState.InCall) {
            LargeButton(
                text = stringResource(R.string.end_call),
                onClick = onEnd,
                colors = ButtonDefaults.buttonColors(
                    containerColor = MaterialTheme.colorScheme.error,
                    contentColor = MaterialTheme.colorScheme.onError,
                ),
            )
        } else if (needsMicrophone) {
            LargeButton(text = stringResource(R.string.allow_microphone), onClick = onAllowMicrophone)
        }
    }
}

/** @param deviceName 登録済みの端末名。登録済みの場合は、端末名の入力を省略し、サポートする人だけを追加する。 */
@Composable
private fun PairingScreen(
    deviceName: String?,
    onPair: suspend (code: String, name: String) -> PairingResult.Failure?,
    onClose: (() -> Unit)?,
) {
    val scope = rememberCoroutineScope()
    var code by rememberSaveable { mutableStateOf("") }
    var name by rememberSaveable { mutableStateOf(deviceName.orEmpty()) }
    val registered = deviceName != null
    var submitting by remember { mutableStateOf(false) }
    var failure by remember { mutableStateOf<PairingResult.Failure?>(null) }

    FormScreen(stringResource(if (registered) R.string.add_viewer_title else R.string.pairing_title)) {
        Text(stringResource(if (registered) R.string.add_viewer_description else R.string.pairing_description))
        OutlinedTextField(
            value = code,
            onValueChange = { code = it },
            modifier = Modifier.fillMaxWidth(),
            label = { Text(stringResource(R.string.pairing_code)) },
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
            singleLine = true,
        )
        if (!registered) {
            OutlinedTextField(
                value = name,
                onValueChange = { name = it.take(MAX_NAME_LENGTH) },
                modifier = Modifier.fillMaxWidth(),
                label = { Text(stringResource(R.string.pairing_name)) },
                singleLine = true,
            )
        }
        failure?.let {
            Text(
                text = stringResource(it.text),
                modifier = Modifier.semantics { liveRegion = LiveRegionMode.Assertive },
                color = MaterialTheme.colorScheme.error,
            )
        }
        Button(
            onClick = {
                submitting = true
                failure = null
                scope.launch {
                    failure = onPair(code, name)
                    submitting = false
                }
            },
            modifier = Modifier.fillMaxWidth().heightIn(min = 56.dp),
            enabled = !submitting && normalizePairingCode(code).length == PAIRING_CODE_LENGTH && name.isNotBlank(),
        ) {
            Text(
                stringResource(
                    when {
                        submitting -> R.string.pairing_submitting
                        registered -> R.string.add_viewer_submit
                        else -> R.string.pairing_submit
                    },
                ),
            )
        }
        if (onClose != null) CloseButton(onClose)
    }
}

private val PairingResult.Failure.text: Int
    get() = when (this) {
        PairingResult.Failure.INVALID_CODE -> R.string.pairing_invalid_code
        PairingResult.Failure.INVALID_NAME -> R.string.pairing_invalid_name
        PairingResult.Failure.RATE_LIMITED -> R.string.pairing_rate_limited
        PairingResult.Failure.UNAVAILABLE -> R.string.pairing_unavailable
        PairingResult.Failure.NOT_SAVED -> R.string.pairing_not_saved
    }

@Composable
private fun SettingsScreen(
    deviceName: String,
    missing: Set<MissingItem>,
    onOpenSetup: () -> Unit,
    onAddViewer: () -> Unit,
    onOpenLicenses: () -> Unit,
    onClose: () -> Unit,
) {
    FormScreen(stringResource(R.string.settings_title)) {
        if (missing.isNotEmpty()) {
            MissingList(missing)
            Button(onClick = onOpenSetup, modifier = Modifier.fillMaxWidth().heightIn(min = 56.dp)) {
                Text(stringResource(R.string.settings_open_setup))
            }
        }
        Text(stringResource(R.string.settings_device_name, deviceName))
        Text(stringResource(R.string.settings_version, BuildConfig.VERSION_NAME))
        Button(onClick = onAddViewer, modifier = Modifier.fillMaxWidth().heightIn(min = 56.dp)) {
            Text(stringResource(R.string.add_viewer_title))
        }
        TextButton(onClick = onOpenLicenses, modifier = Modifier.fillMaxWidth().heightIn(min = 56.dp)) {
            Text(stringResource(R.string.licenses_title))
        }
        CloseButton(onClose)
    }
}

/** 子が初期設定で使用する画面の共通の配置 */
@Composable
internal fun FormScreen(title: String, content: @Composable ColumnScope.() -> Unit) {
    Box(
        Modifier.fillMaxSize().safeDrawingPadding().imePadding().verticalScroll(rememberScrollState()),
        contentAlignment = Alignment.TopCenter,
    ) {
        Column(
            Modifier.widthIn(max = 480.dp).fillMaxWidth().padding(24.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            Text(title, style = MaterialTheme.typography.headlineMedium)
            content()
        }
    }
}

@Composable
internal fun CloseButton(onClick: () -> Unit) {
    TextButton(onClick = onClick, modifier = Modifier.fillMaxWidth().heightIn(min = 56.dp)) {
        Text(stringResource(R.string.close))
    }
}

@Composable
private fun LargeButton(
    text: String,
    onClick: () -> Unit,
    colors: ButtonColors = ButtonDefaults.buttonColors(),
) {
    Button(onClick = onClick, modifier = Modifier.fillMaxWidth().heightIn(min = 88.dp), colors = colors) {
        Text(text, fontSize = 32.sp, fontWeight = FontWeight.Bold)
    }
}
