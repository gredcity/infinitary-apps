import Foundation
import Testing
@testable import InfinitaryKit

/// SCR-50's approved plan: the phone shows the summary of Settings → Devices → Resources, only what each computer's
/// reporting permission allows, and a withdrawn permission clears what it covered (docs/ios.md, "Resources in Devices").
/// The fixtures are the answers a computer sends on `inf:devices:home-resource` and `inf:devices:private-resources`.
struct PhoneResourcesTests {
    private let laptop = PhoneComputerPresence(id: "device-laptop", name: "Travel laptop", inReach: true)

    private func json(_ text: String) throws -> PhoneJSON {
        try JSONDecoder().decode(PhoneJSON.self, from: Data(text.utf8))
    }

    /// A computer with 16 GiB of memory, 6 GiB in use and 37.5% of its CPU busy, read 1.5 seconds ago, holding one
    /// running high-priority run and one waiting run with no priority.
    private func homeReading() throws -> PhoneJSON {
        try json("""
        {"reading": {"status": "fresh", "ageMs": 1500, "memoryUsedBytes": 6442450944,
                     "observation": {"cpu": {"idleFraction": 0.625}, "memory": {"totalBytes": 17179869184}}},
         "load": {"status": "fresh", "runs": [{"state": "running", "priority": 1}, {"state": "waiting"}]}}
        """)
    }

    /// The laptop's report at authority revision `revision`: 8 GiB of memory, 4.8 GiB in use, 10% of its CPU busy.
    private func laptopReports(revision: Int, enabled: Bool = true, reportAge: String = "4000") throws -> PhoneJSON {
        try json("""
        [{"deviceId": "device-laptop", "authorityRevision": \(revision), "enabled": \(enabled), "reportAgeMs": \(reportAge),
          "prioritiesAgeMs": 4000, "priorities": {"running": [1, 0, 2, 0], "waiting": [0, 0, 1, 3]},
          "report": {"status": "sampled", "logicalCpus": 8, "idleFraction": 0.9, "memoryTotalBytes": 8589934592,
                     "memoryUsedBytes": 5153960755}}]
        """)
    }

    @Test func homeReadingShowsWhilePermittedAndClearsWhenPermissionIsWithdrawn() throws {
        var hold = PhoneResourceHold()
        let generation = hold.homeGeneration
        hold.readPermission(true, generation: generation)
        hold.readHome(try homeReading(), askedAt: 1000, generation: generation)

        let shown = hold.summary(homeName: "Studio", computers: [], now: 1500).rows[0]
        #expect(shown.name == "Studio")
        #expect(shown.reading == "Measured: 37.5% CPU · 6.4 / 17.2 GB memory")
        #expect(shown.holds == "Declared holds: 1")
        #expect(shown.priorities == [
            "Running · Priority: Urgent: 0 · High: 1 · Normal: 0 · Low: 0",
            "Waiting · Priority: Urgent: 0 · High: 0 · Normal: 1 · Low: 0",
        ])

        hold.heardPermission(false)
        // A reading asked before the withdrawal and answered after it is dropped.
        hold.readHome(try homeReading(), askedAt: 1200, generation: generation)
        let withdrawn = hold.summary(homeName: "Studio", computers: [], now: 1600).rows[0]
        #expect(withdrawn.reading == "Resource reporting permission is off for this computer.")
        #expect(withdrawn.holds == nil)
        #expect(withdrawn.priorities.isEmpty)

        // Turned on again, it shows nothing from before the withdrawal until the computer is read again.
        hold.heardPermission(true)
        let regranted = hold.summary(homeName: "Studio", computers: [], now: 1700).rows[0]
        #expect(regranted.reading == "Reading unavailable")
        #expect(regranted.holds == nil)
    }

    @Test func otherComputersReportsClearWhenTheirAuthorityRevisionChanges() throws {
        var hold = PhoneResourceHold()
        hold.readReports(try laptopReports(revision: 3), askedAt: 1000, generation: hold.workGeneration)
        let shown = hold.summary(homeName: "Studio", computers: [laptop], now: 2000).rows[1]
        #expect(shown.name == "Travel laptop")
        #expect(shown.reading == "Measured: 10% CPU · 5.2 / 8.6 GB memory")
        #expect(shown.priorities == [
            "Running · Priority: Urgent: 1 · High: 0 · Normal: 2 · Low: 0",
            "Waiting · Priority: Urgent: 0 · High: 0 · Normal: 1 · Low: 3",
        ])

        // The same revision is the same permission and session: the reports stay.
        hold.heardReports(try laptopReports(revision: 3))
        #expect(hold.summary(homeName: "Studio", computers: [laptop], now: 2000).rows[1] == shown)

        // A permission withdrawn on the laptop raises the revision: its reading and counts go before any reread.
        let before = hold.workGeneration
        hold.heardReports(try laptopReports(revision: 4))
        hold.readReports(try laptopReports(revision: 3), askedAt: 900, generation: before)
        let cleared = hold.summary(homeName: "Studio", computers: [laptop], now: 2000).rows[1]
        #expect(cleared.reading == "Reading unavailable")
        #expect(cleared.priorities.isEmpty)
    }

    @Test func aComputerWithItsPermissionOffSaysSoAndShowsNoCounts() throws {
        var hold = PhoneResourceHold()
        hold.readReports(try laptopReports(revision: 5, enabled: false), askedAt: 1000, generation: hold.workGeneration)
        let row = hold.summary(homeName: "Studio", computers: [laptop], now: 1000).rows[1]
        #expect(row.reading == "Resource reporting permission is off for this computer.")
    }

    @Test func aReadingCountsOnlyUntilItsAgePlusTheTimeSinceItWasAskedReachesTheLimit() throws {
        var hold = PhoneResourceHold()
        hold.readReports(try laptopReports(revision: 3), askedAt: 1000, generation: hold.workGeneration)
        // 4 s old when answered and asked at 1 s: under the 10 s limit until 7 s on the same clock.
        let last = hold.summary(homeName: "Studio", computers: [laptop], now: 6999)
        #expect(last.rows[1].reading == "Measured: 10% CPU · 5.2 / 8.6 GB memory")
        #expect(last.nextExpiryMs == 1)
        let expired = hold.summary(homeName: "Studio", computers: [laptop], now: 7000)
        #expect(expired.rows[1].reading == "Reading unavailable")
        #expect(expired.rows[1].priorities.isEmpty)
        #expect(expired.nextExpiryMs == nil)

        // A report without its age, as from a computer before report ages, is never counted fresh.
        var ageless = PhoneResourceHold()
        ageless.readReports(try laptopReports(revision: 3, reportAge: "null"), askedAt: 1000, generation: ageless.workGeneration)
        #expect(ageless.summary(homeName: "Studio", computers: [laptop], now: 1000).rows[1].reading == "Reading unavailable")
    }
}
