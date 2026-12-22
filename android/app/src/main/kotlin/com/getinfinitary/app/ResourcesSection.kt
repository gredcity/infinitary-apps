package com.getinfinitary.app

import android.os.SystemClock
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.getinfinitary.kit.PhoneMessages
import com.getinfinitary.kit.PhoneResources
import com.getinfinitary.kit.PhoneSession

/**
 * Resources at the top of Settings → Devices, the iPhone's `PhoneResourcesSection` (docs/android.md, "Resources in
 * Devices"): the computer and each other computer that runs work, with what its reporting permission lets this device
 * read. It reads only while it shows.
 */
@Composable
fun ResourcesSection(session: PhoneSession) {
    val palette = LocalPalette.current
    val resources = remember(session) { PhoneResources(session, SystemClock::elapsedRealtime) }
    val summary by resources.summary.collectAsState()
    LaunchedEffect(resources) { resources.follow() }
    Column(verticalArrangement = Arrangement.spacedBy(PhoneTheme.space2), modifier = Modifier.padding(bottom = PhoneTheme.space3)) {
        Text(PhoneMessages.`resourceDashboardTitle`(), style = PhoneFonts.headline, color = palette.text, modifier = Modifier.semantics { heading() })
        Text(PhoneMessages.`resourceDashboardPartial`(), style = PhoneFonts.callout, color = palette.secondary)
        for (row in summary.rows) {
            Column(verticalArrangement = Arrangement.spacedBy(2.dp), modifier = Modifier.testTag("resource-row-${row.id.ifEmpty { "home" }}")) {
                Text(row.name, style = PhoneFonts.subheadline, fontWeight = FontWeight.SemiBold, color = palette.text)
                Text(row.reading, style = PhoneFonts.callout, color = palette.secondary)
                row.holds?.let { Text(it, style = PhoneFonts.callout, color = palette.secondary) }
                for (line in row.priorities) Text(line, style = PhoneFonts.callout, color = palette.secondary)
            }
        }
    }
}
