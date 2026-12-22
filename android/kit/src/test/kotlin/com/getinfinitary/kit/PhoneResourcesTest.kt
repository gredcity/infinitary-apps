package com.getinfinitary.kit

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/**
 * SCR-50's approved plan: the phone shows the summary of Settings → Devices → Resources, only what each computer's
 * reporting permission allows, and a withdrawn permission clears what it covered (docs/android.md, "Resources in
 * Devices"), as the iPhone's `PhoneResourcesTests`. The fixtures are the answers a computer sends on
 * `inf:devices:home-resource` and `inf:devices:private-resources`.
 */
class PhoneResourcesTest {
    private val laptop = PhoneComputerPresence("device-laptop", "Travel laptop", true)

    @Before fun words() = EnglishWords.use()

    /**
     * A computer with 16 GiB of memory, 6 GiB in use and 37.5% of its CPU busy, read 1.5 seconds ago, holding one
     * running high-priority run and one waiting run with no priority.
     */
    private fun homeReading(): JsonElement = Json.parseToJsonElement("""
        {"reading": {"status": "fresh", "ageMs": 1500, "memoryUsedBytes": 6442450944,
                     "observation": {"cpu": {"idleFraction": 0.625}, "memory": {"totalBytes": 17179869184}}},
         "load": {"status": "fresh", "runs": [{"state": "running", "priority": 1}, {"state": "waiting"}]}}
    """)

    /** The laptop's report at authority revision `revision`: 8 GiB of memory, 4.8 GiB in use, 10% of its CPU busy. */
    private fun laptopReports(revision: Int, enabled: Boolean = true, reportAge: String = "4000"): JsonElement = Json.parseToJsonElement("""
        [{"deviceId": "device-laptop", "authorityRevision": $revision, "enabled": $enabled, "reportAgeMs": $reportAge,
          "prioritiesAgeMs": 4000, "priorities": {"running": [1, 0, 2, 0], "waiting": [0, 0, 1, 3]},
          "report": {"status": "sampled", "logicalCpus": 8, "idleFraction": 0.9, "memoryTotalBytes": 8589934592,
                     "memoryUsedBytes": 5153960755}}]
    """)

    @Test fun homeReadingShowsWhilePermittedAndClearsWhenPermissionIsWithdrawn() {
        val hold = PhoneResourceHold()
        val generation = hold.homeGeneration
        hold.readPermission(true, generation)
        hold.readHome(homeReading(), 1000.0, generation)

        val shown = hold.summary("Studio", emptyList(), 1500.0).rows[0]
        assertEquals("Studio", shown.name)
        assertEquals("Measured: 37.5% CPU · 6.4 / 17.2 GB memory", shown.reading)
        assertEquals("Declared holds: 1", shown.holds)
        assertEquals(listOf(
            "Running · Priority: Urgent: 0 · High: 1 · Normal: 0 · Low: 0",
            "Waiting · Priority: Urgent: 0 · High: 0 · Normal: 1 · Low: 0",
        ), shown.priorities)

        hold.heardPermission(false)
        // A reading asked before the withdrawal and answered after it is dropped.
        hold.readHome(homeReading(), 1200.0, generation)
        val withdrawn = hold.summary("Studio", emptyList(), 1600.0).rows[0]
        assertEquals("Resource reporting permission is off for this computer.", withdrawn.reading)
        assertNull(withdrawn.holds)
        assertTrue(withdrawn.priorities.isEmpty())

        // Turned on again, it shows nothing from before the withdrawal until the computer is read again.
        hold.heardPermission(true)
        val regranted = hold.summary("Studio", emptyList(), 1700.0).rows[0]
        assertEquals("Reading unavailable", regranted.reading)
        assertNull(regranted.holds)
    }

    @Test fun otherComputersReportsClearWhenTheirAuthorityRevisionChanges() {
        val hold = PhoneResourceHold()
        hold.readReports(laptopReports(3), 1000.0, hold.workGeneration)
        val shown = hold.summary("Studio", listOf(laptop), 2000.0).rows[1]
        assertEquals("Travel laptop", shown.name)
        assertEquals("Measured: 10% CPU · 5.2 / 8.6 GB memory", shown.reading)
        assertEquals(listOf(
            "Running · Priority: Urgent: 1 · High: 0 · Normal: 2 · Low: 0",
            "Waiting · Priority: Urgent: 0 · High: 0 · Normal: 1 · Low: 3",
        ), shown.priorities)

        // The same revision is the same permission and session: the reports stay.
        hold.heardReports(laptopReports(3))
        assertEquals(shown, hold.summary("Studio", listOf(laptop), 2000.0).rows[1])

        // A permission withdrawn on the laptop raises the revision: its reading and counts go before any reread.
        val before = hold.workGeneration
        hold.heardReports(laptopReports(4))
        hold.readReports(laptopReports(3), 900.0, before)
        val cleared = hold.summary("Studio", listOf(laptop), 2000.0).rows[1]
        assertEquals("Reading unavailable", cleared.reading)
        assertTrue(cleared.priorities.isEmpty())
    }

    @Test fun aComputerWithItsPermissionOffSaysSo() {
        val hold = PhoneResourceHold()
        hold.readReports(laptopReports(5, enabled = false), 1000.0, hold.workGeneration)
        assertEquals("Resource reporting permission is off for this computer.", hold.summary("Studio", listOf(laptop), 1000.0).rows[1].reading)
    }

    @Test fun aReadingCountsOnlyUntilItsAgePlusTheTimeSinceItWasAskedReachesTheLimit() {
        val hold = PhoneResourceHold()
        hold.readReports(laptopReports(3), 1000.0, hold.workGeneration)
        // 4 s old when answered and asked at 1 s: under the 10 s limit until 7 s on the same clock.
        val last = hold.summary("Studio", listOf(laptop), 6999.0)
        assertEquals("Measured: 10% CPU · 5.2 / 8.6 GB memory", last.rows[1].reading)
        assertEquals(1.0, last.nextExpiryMs!!, 0.0)
        val expired = hold.summary("Studio", listOf(laptop), 7000.0)
        assertEquals("Reading unavailable", expired.rows[1].reading)
        assertTrue(expired.rows[1].priorities.isEmpty())
        assertNull(expired.nextExpiryMs)

        // A report without its age, as from a computer before report ages, is never counted fresh.
        val ageless = PhoneResourceHold()
        ageless.readReports(laptopReports(3, reportAge = "null"), 1000.0, ageless.workGeneration)
        assertEquals("Reading unavailable", ageless.summary("Studio", listOf(laptop), 1000.0).rows[1].reading)
    }
}
