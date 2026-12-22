package com.getinfinitary.kit

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonPrimitive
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

    // SCR-50: no late reply from before the disconnect can refill either row, in any delivery order.
    @Test fun aDropInvalidatesEveryOutstandingAnswer() {
        for (first in 0..2) for (second in 0..2) {
            if (first == second) continue
            for (drop in 0..3) {
                val hold = PhoneResourceHold()
                val home = hold.homeGeneration
                val work = hold.workGeneration
                val order = listOf(first, second, 3 - first - second)
                for (i in 0..3) {
                    if (i == drop) hold.clear()
                    when (order.getOrNull(i)) {
                        0 -> hold.readPermission(true, home)
                        1 -> hold.readHome(homeReading(), 0.0, home)
                        2 -> hold.readReports(laptopReports(1), 0.0, work)
                    }
                    if (i >= drop) {
                        assertNull(hold.permission)
                        assertNull(hold.home)
                        assertTrue(hold.reports.isEmpty())
                        assertNull(hold.authority)
                    }
                }
            }
        }
    }

    // SCR-50: absence is not zero. Each measurement needs its own inputs, not those of a different fact.
    @Test fun partialAnswersNeverSupplyMissingNumbersOrUnauthorizedCounts() {
        for (permission in listOf("true", "false", "null")) for (idle in listOf("1", "null", "-1")) {
            for (total in listOf("8000000000", "null", "0")) for (running in listOf("[0,0,0,0]", "[]", "[0,0,null,0]", "[1e40,0,0,0]")) {
                val hold = PhoneResourceHold()
                hold.readReports(PhoneJson.parse("""[{"deviceId":"device-laptop","enabled":$permission,"authorityRevision":3,
                    "reportAgeMs":0,"report":{"status":"sampled","idleFraction":$idle,"memoryTotalBytes":$total,"memoryUsedBytes":0},
                    "prioritiesAgeMs":0,"priorities":{"running":$running,"waiting":[0,0,0,0]}}]"""), 0.0, 0)
                val row = hold.summary("Studio", listOf(laptop), 0.0).rows[1]
                val expected = when {
                    permission == "false" -> "Resource reporting permission is off for this computer."
                    permission != "true" || idle != "1" -> "Reading unavailable"
                    total != "8000000000" -> "Measured: 0% CPU · memory unavailable"
                    else -> "Measured: 0% CPU · 0 / 8 GB memory"
                }
                assertEquals(expected, row.reading)
                assertEquals(if (permission == "true" && running == "[0,0,0,0]") 2 else 0, row.priorities.size)
            }
        }
        val hold = PhoneResourceHold()
        hold.readPermission(true, 0)
        for (idle in listOf("1", "null")) {
            hold.readHome(PhoneJson.parse("""{"reading":{"status":"fresh","ageMs":0,"memoryUsedBytes":0,
                "observation":{"cpu":{"idleFraction":$idle}}},"load":{"status":"fresh"}}"""), 0.0, 0)
            val row = hold.summary("Studio", emptyList(), 0.0).rows.single()
            assertEquals(if (idle == "1") "Measured: 0% CPU · memory unavailable" else "Reading unavailable", row.reading)
            assertNull(row.holds)
            assertTrue(row.priorities.isEmpty())
        }
    }

    // SCR-50: drive the real session through a quick redial, while the patient reach label stays unchanged.
    @OptIn(ExperimentalCoroutinesApi::class)
    @Test fun readsStayIndependentAndRedialClearsBeforeTheNextPoll() = runTest {
        val served = mapOf(
            PhoneRequest.computers.raw to PhoneJson.parse("""[{"id":"device-laptop","name":"Travel laptop","inReach":true}]"""),
            PhoneRequest.homeResourcePermission.raw to JsonPrimitive(true),
            PhoneRequest.homeResource.raw to homeReading(), PhoneRequest.privateResources.raw to laptopReports(3),
        )
        val first = StandInComputer(served)
        val second = StandInComputer(served)
        val sockets = mutableListOf(first, second)
        val session = PhoneSession(JoinedMac(listOf("192.168.1.20:47623"), "a".repeat(43), "phone-1", "Studio"),
            dialer = { sockets.removeFirst() }, scope = backgroundScope, now = { testScheduler.currentTime },
            decoding = StandardTestDispatcher(testScheduler))
        var sleepMs = 0L
        val reader = PhoneResources(session) { testScheduler.currentTime + sleepMs }
        fun connect(socket: StandInComputer) {
            socket.welcome(0, "reload"); runCurrent()
            repeat(3) { socket.answer(); runCurrent() }
        }
        fun sent(channel: PhoneRequest) = first.invokes.filter { it["channel"].text == channel.raw }
        session.start(); runCurrent()
        connect(first)
        val following = backgroundScope.launch { reader.follow() }
        runCurrent()
        repeat(2) { first.answer(); runCurrent() }
        val shown = reader.summary.value.rows
        assertEquals("Declared holds: 1", shown.first().holds)
        assertEquals(2, shown[1].priorities.size)

        // Hold the second work reply across two ticks and live notices. Only home should continue to poll.
        repeat(3) { index ->
            advanceTimeBy(PhoneResourceContract.refreshMs.toLong()); runCurrent()
            first.frame("t" to "live", "channel" to PhoneResourceContract.reportsLive, "payload" to laptopReports(3))
            runCurrent()
            assertEquals(index + 2, sent(PhoneRequest.homeResourcePermission).size)
            assertEquals(2, sent(PhoneRequest.privateResources).size)
            for (request in listOf(PhoneRequest.homeResourcePermission, PhoneRequest.homeResource)) {
                first.frame("t" to "result", "id" to sent(request).last()["id"].whole, "ok" to true, "value" to served[request.raw]); runCurrent()
            }
        }
        first.frame("t" to "result", "id" to sent(PhoneRequest.privateResources).last()["id"].whole, "ok" to true, "value" to laptopReports(3))
        runCurrent()
        assertEquals(3, sent(PhoneRequest.privateResources).size)
        first.frame("t" to "result", "id" to sent(PhoneRequest.privateResources).last()["id"].whole, "ok" to true, "value" to laptopReports(3))
        runCurrent()
        assertEquals(3, sent(PhoneRequest.privateResources).size)
        first.inbox.close(); runCurrent()
        assertEquals(PhoneReach.InReach, session.reach.value)
        assertEquals(PhoneResourceHold.waiting("Studio"), reader.summary.value)
        connect(second)
        assertEquals(shown, reader.summary.value.rows)
        // A kept socket on foreground must age out the pre-sleep answers before any reply arrives.
        sleepMs = PhoneResourceContract.maxAgeMs.toLong()
        session.start()
        assertTrue(reader.summary.value.rows.all { it.reading == "Reading unavailable" && it.holds == null && it.priorities.isEmpty() })
        following.cancel(); runCurrent()
        assertEquals(PhoneResourceHold.waiting("Studio"), reader.summary.value)
        session.stop()
    }
}
