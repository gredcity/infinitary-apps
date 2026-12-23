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
        #expect(row.priorities.isEmpty)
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

    // SCR-50: no late reply from before the disconnect can refill either row, in any delivery order.
    @Test func aDropInvalidatesEveryOutstandingAnswer() throws {
        for first in 0...2 { for second in 0...2 where second != first {
            for drop in 0...3 {
                var hold = PhoneResourceHold()
                let home = hold.homeGeneration, work = hold.workGeneration
                let order = [first, second, 3 - first - second]
                for i in 0...3 {
                    if i == drop { hold.clear() }
                    if i < 3 {
                        switch order[i] {
                        case 0: hold.readPermission(true, generation: home)
                        case 1: hold.readHome(try homeReading(), askedAt: 0, generation: home)
                        default: hold.readReports(try laptopReports(revision: 1), askedAt: 0, generation: work)
                        }
                    }
                    if i >= drop {
                        #expect(hold.permission == nil)
                        #expect(hold.home == nil)
                        #expect(hold.reports.isEmpty)
                        #expect(hold.authority == nil)
                    }
                }
            }
        }}
    }

    // SCR-50: absence is not zero. Each measurement needs its own inputs, not those of a different fact.
    @Test func partialAnswersNeverSupplyMissingNumbersOrUnauthorizedCounts() throws {
        for permission in ["true", "false", "null"] { for idle in ["1", "null", "-1"] {
            for total in ["8000000000", "null", "0"] { for running in ["[0,0,0,0]", "[]", "[0,0,null,0]", "[1e40,0,0,0]"] {
                var hold = PhoneResourceHold()
                hold.readReports(try json("""
                    [{"deviceId":"device-laptop","enabled":\(permission),"authorityRevision":3,
                      "reportAgeMs":0,"report":{"status":"sampled","idleFraction":\(idle),"memoryTotalBytes":\(total),"memoryUsedBytes":0},
                      "prioritiesAgeMs":0,"priorities":{"running":\(running),"waiting":[0,0,0,0]}}]
                    """), askedAt: 0, generation: 0)
                let row = hold.summary(homeName: "Studio", computers: [laptop], now: 0).rows[1]
                let expected = permission == "false" ? "Resource reporting permission is off for this computer."
                    : permission != "true" || idle != "1" ? "Reading unavailable"
                    : total != "8000000000" ? "Measured: 0% CPU · memory unavailable"
                    : "Measured: 0% CPU · 0 / 8 GB memory"
                #expect(row.reading == expected)
                #expect(row.priorities.count == (permission == "true" && running == "[0,0,0,0]" ? 2 : 0))
            }}
        }}
        var hold = PhoneResourceHold()
        hold.readPermission(true, generation: 0)
        for idle in ["1", "null"] {
            hold.readHome(try json("""
                {"reading":{"status":"fresh","ageMs":0,"memoryUsedBytes":0,
                  "observation":{"cpu":{"idleFraction":\(idle)}}},"load":{"status":"fresh"}}
                """), askedAt: 0, generation: 0)
            let row = hold.summary(homeName: "Studio", computers: [], now: 0).rows[0]
            #expect(row.reading == (idle == "1" ? "Measured: 0% CPU · memory unavailable" : "Reading unavailable"))
            #expect(row.holds == nil)
            #expect(row.priorities.isEmpty)
        }
    }

    // SCR-50: use the session's in-memory socket for real contact transitions, with controlled resource answers and ticks.
    @Test @MainActor func theRunningReaderKeepsPollingHomeAndReconcilesOnContact() async throws {
        let session = ReadOnlySession.sample()
        let reader = PhoneResources(session: session)
        let ticks = AsyncStream<Void>.makeStream()
        let replies = AsyncStream<PhoneJSON>.makeStream()
        let home = try homeReading()
        var homes = 0, work = 0
        let following = Task { @MainActor in
            await reader.follow(read: { channel in
                switch channel {
                case .homeResourcePermission: return .bool(true)
                case .homeResource: homes += 1; return home
                case .privateResources: work += 1; return await replies.stream.first { @Sendable _ in true }
                default: return nil
                }
            }, wait: { _ = await ticks.stream.first { @Sendable _ in true } })
        }
        defer { following.cancel(); ticks.continuation.finish(); replies.continuation.finish(); session.stop() }
        func until(_ ready: () -> Bool) async throws {
            let deadline = ContinuousClock.now + .seconds(3)
            while !ready() && ContinuousClock.now < deadline { await Task.yield() }
            try #require(ready())
        }
        session.start()
        try await until { reader.summary.rows.first?.holds == "Declared holds: 1" && work == 1 }
        for count in 2...4 {
            session.onResourcesHeard?(PhoneResourceContract.reportsLive, try laptopReports(revision: 3))
            ticks.continuation.yield(())
            try await until { homes == count }
            #expect(work == 1)
        }
        replies.continuation.yield(try laptopReports(revision: 3))
        try await until { work == 2 }
        session.stop()
        #expect(reader.summary == PhoneResourceHold.waiting(homeName: session.mac.name))
        replies.continuation.yield(try laptopReports(revision: 3))
        session.start()
        try await until { homes == 5 && work == 3 && reader.summary.rows.first?.holds == "Declared holds: 1" }
        following.cancel()
        await following.value
        #expect(reader.summary == PhoneResourceHold.waiting(homeName: session.mac.name))
        #expect(session.onResourceContact == nil)
    }
}
