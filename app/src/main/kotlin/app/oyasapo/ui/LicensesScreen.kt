package app.oyasapo.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import app.oyasapo.R

/** licenses.txt で、ライブラリの名前の行の先頭に付ける記号 */
private const val HEADING = "■ "

/** アプリと、含まれるライブラリのライセンスの全文。長いため、表示する段落だけを描画する。 */
@Composable
internal fun LicensesScreen(onClose: () -> Unit) {
    val resources = LocalResources.current
    val paragraphs = remember(resources) {
        resources.openRawResource(R.raw.licenses).bufferedReader().use { it.readText() }.trim().split("\n\n")
    }
    Column(Modifier.fillMaxSize().safeDrawingPadding()) {
        LazyColumn(
            Modifier.weight(1f).fillMaxWidth(),
            contentPadding = PaddingValues(24.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            item { Text(stringResource(R.string.licenses_title), style = MaterialTheme.typography.headlineMedium) }
            items(paragraphs) {
                if (it.startsWith(HEADING)) {
                    Text(
                        it.removePrefix(HEADING),
                        Modifier.semantics { heading() },
                        style = MaterialTheme.typography.titleMedium,
                    )
                } else {
                    Text(it, style = MaterialTheme.typography.bodySmall)
                }
            }
        }
        CloseButton(onClose)
    }
}
