import Foundation
import Observation

/// Resources in Settings → Devices (docs/ios.md, "Resources in Devices"): the summary the computer's own Resources
/// shows, limited to what each computer's reporting permission lets a paired view read. The computer's own reading
/// comes only while its home resource reporting is on, and another computer's reading and priority counts only while
/// that computer's own reporting permission is on; a withdrawn permission clears what it covered at once.
public struct PhoneResourceSummary: Equatable, Sendable {
    public struct Row: Equatable, Sendable, Identifiable {
        public let id: String
        public let name: String
        /// The measured CPU and memory, that the permission is off, or that the reading is unavailable.
        public let reading: String
        /// How many declared holds are running, where the computer said so freshly.
        public let holds: String?
        /// Running holds, then waiting ones, counted by priority.
        public let priorities: [String]
    }
    public let rows: [Row]
    /// Milliseconds until the next reading shown here passes its age limit, or nil when none will.
    public let nextExpiryMs: Double?
}

/// What the phone holds of the computer's answers, and when it asked for each: the pure part of `PhoneResources`.
public struct PhoneResourceHold: Equatable, Sendable {
    /// The computer's own reporting permission, or nil while unknown or unread, as from a computer without it.
    public private(set) var permission: Bool?
    /// The computer's own reading, beside the time its request started.
    public private(set) var home: (answer: PhoneJSON, askedAt: Double)?
    /// The other computers' reports, beside the time their request started.
    public private(set) var reports: [PhoneJSON] = []
    public private(set) var reportsAskedAt: Double?
    /// The authority revision the held reports share, nil when they share none.
    public private(set) var authority: Double?
    /// Raised by each change that makes an answer still on its way out of date.
    public private(set) var homeGeneration = 0
    public private(set) var workGeneration = 0

    public init() {}

    public static func == (left: Self, right: Self) -> Bool {
        left.permission == right.permission && left.home?.answer == right.home?.answer
            && left.home?.askedAt == right.home?.askedAt && left.reports == right.reports
            && left.reportsAskedAt == right.reportsAskedAt && left.authority == right.authority
            && left.homeGeneration == right.homeGeneration && left.workGeneration == right.workGeneration
    }

    /// The computer said its own permission changed: whatever reading the phone holds or awaits is from before it.
    public mutating func heardPermission(_ enabled: Bool) {
        permission = enabled
        home = nil
        homeGeneration += 1
    }

    /// The computer's permission answer, read under `generation`.
    public mutating func readPermission(_ enabled: Bool?, generation: Int) {
        guard generation == homeGeneration else { return }
        permission = enabled
        if enabled != true { home = nil }
    }

    /// The computer's own reading, asked at `askedAt` under `generation`, or nil when it could not be read.
    public mutating func readHome(_ answer: PhoneJSON?, askedAt: Double, generation: Int) {
        guard generation == homeGeneration else { return }
        home = answer.map { ($0, askedAt) }
    }

    /// The computer's live word that the other computers' reports changed. A new authority revision, or none, means a
    /// permission or session changed, so every held report goes at once; the phone then reads them again.
    public mutating func heardReports(_ live: PhoneJSON) {
        let revision = Self.revision(live.list)
        if revision == nil || revision != authority {
            reports = []
            reportsAskedAt = nil
            authority = revision
            workGeneration += 1
        }
    }

    /// The other computers' reports, asked at `askedAt` under `generation`, or nil when they could not be read.
    public mutating func readReports(_ answer: PhoneJSON?, askedAt: Double, generation: Int) {
        guard generation == workGeneration else { return }
        reports = answer?.list ?? []
        reportsAskedAt = answer == nil ? nil : askedAt
        authority = answer.flatMap { Self.revision($0.list) }
    }

    /// Everything goes, as when the page closes or the computer goes out of reach.
    public mutating func clear() {
        permission = nil
        home = nil
        reports = []
        reportsAskedAt = nil
        authority = nil
        homeGeneration += 1
        workGeneration += 1
    }

    private static func revision(_ reports: [PhoneJSON]) -> Double? {
        guard let first = reports.first?["authorityRevision"].numeric else { return nil }
        return reports.allSatisfy({ $0["authorityRevision"].numeric == first }) ? first : nil
    }

    /// The rows at `now`, on the same clock as the times asked: the computer first, under `homeName`, then each other
    /// computer that runs work by its name. A reading counts only while its age plus the time since it was asked stays
    /// under the computer's age limit, as the computer's Resources reckons it.
    public func summary(homeName: String, computers: [PhoneComputerPresence], now: Double) -> PhoneResourceSummary {
        var next: Double?
        func remaining(_ age: Double?, since askedAt: Double?) -> Double {
            guard let age, let askedAt, age >= 0, now >= askedAt else { return 0 }
            let left = PhoneResourceContract.maxAgeMs - age - (now - askedAt)
            if left > 0 { next = min(next ?? left, left) }
            return max(left, 0)
        }
        var rows: [PhoneResourceSummary.Row] = []
        let answer = home?.answer
        let reading = answer?["reading"] ?? .null
        let fresh = reading["status"].text == "fresh"
        let homeLeft = permission == true ? remaining(fresh ? reading["ageMs"].numeric : 0, since: home?.askedAt) : 0
        let load = homeLeft > 0 ? Self.freshRuns(answer?["load"]) : nil
        rows.append(PhoneResourceSummary.Row(
            id: "",
            name: homeName,
            reading: permission == false ? PhoneMessages.resourceReportingPermissionOff()
                : homeLeft > 0 && fresh ? Self.measured(
                    idle: reading["observation"]["cpu"]["idleFraction"].numeric,
                    used: reading["memoryUsedBytes"].numeric,
                    total: reading["observation"]["memory"]["totalBytes"].numeric)
                : PhoneMessages.resourceDashboardUnavailable(),
            holds: load.map { runs in
                PhoneMessages.resourceDashboardHolds(count: Self.count(runs.filter { $0["state"].text == "running" }.count))
            },
            priorities: load.map { Self.priorities(running: Self.counts($0, "running"), waiting: Self.counts($0, "waiting")) } ?? []))
        for computer in computers where !computer.id.isEmpty {
            let entry = reports.first { $0["deviceId"].text == computer.id }
            let report = entry?["report"] ?? .null
            let permitted = entry?["enabled"] == .bool(true)
            let sampled = permitted && report["status"].text == "sampled"
            let reportLeft = sampled ? remaining(entry?["reportAgeMs"].numeric, since: reportsAskedAt) : 0
            let counts = entry?["priorities"] ?? .null
            let countsLeft = !permitted || counts == .null ? 0 : remaining(entry?["prioritiesAgeMs"].numeric, since: reportsAskedAt)
            rows.append(PhoneResourceSummary.Row(
                id: computer.id,
                name: computer.name,
                reading: entry?["enabled"] == .bool(false) ? PhoneMessages.resourceReportingPermissionOff()
                    : reportLeft > 0 ? Self.measured(
                        idle: report["idleFraction"].numeric,
                        used: report["memoryUsedBytes"].numeric,
                        total: report["memoryTotalBytes"].numeric)
                    : PhoneMessages.resourceDashboardUnavailable(),
                holds: nil,
                priorities: countsLeft > 0 ? Self.reportedPriorities(counts) : []))
        }
        return PhoneResourceSummary(rows: rows, nextExpiryMs: next)
    }

    /// The summary before anything is read: the computer, its reading not yet known.
    public static func waiting(homeName: String) -> PhoneResourceSummary {
        PhoneResourceHold().summary(homeName: homeName, computers: [], now: 0)
    }

    // The wire carries nonnegative safe integers. Never round a malformed count or trap converting it.
    private static func whole(_ number: Double?) -> Int? {
        guard let number, (0...9_007_199_254_740_991).contains(number) else { return nil }
        return Int(exactly: number)
    }

    private static func measured(idle: Double?, used: Double?, total: Double?) -> String {
        guard let idle, (0...1).contains(idle) else { return PhoneMessages.resourceDashboardUnavailable() }
        let cpu = (1 - idle) * 100
        guard let used, let total, whole(used) != nil, whole(total) != nil, total > 0, used <= total else {
            return PhoneMessages.resourceDashboardMemoryUnknown(cpu: amount(cpu))
        }
        return PhoneMessages.resourceDashboardMeasured(cpu: amount(cpu), memory: amount(used / 1_000_000_000),
                                                       total: amount(total / 1_000_000_000))
    }

    private static func freshRuns(_ load: PhoneJSON?) -> [PhoneJSON]? {
        guard load?["status"].text == "fresh", case .array(let runs) = load?["runs"],
              runs.allSatisfy({ $0["state"].text == "running" || $0["state"].text == "waiting" }) else { return nil }
        return runs
    }

    private static func reportedPriorities(_ counts: PhoneJSON) -> [String] {
        func buckets(_ values: [PhoneJSON]) -> [Int]? {
            guard values.count == 4 else { return nil }
            let result = values.compactMap { whole($0.numeric) }
            return result.count == 4 ? result : nil
        }
        guard let running = buckets(counts["running"].list), let waiting = buckets(counts["waiting"].list) else { return [] }
        return priorities(running: running, waiting: waiting)
    }

    /// A declared run's priority counts by its state: urgent, high, normal and low, a run with none counted normal.
    private static func counts(_ runs: [PhoneJSON], _ state: String) -> [Int]? {
        var counts = [0, 0, 0, 0]
        for run in runs where run["state"].text == state {
            guard case .object(let fields) = run else { return nil }
            let priority = fields["priority"] == nil ? 2 : whole(run["priority"].numeric)
            guard let priority, counts.indices.contains(priority) else { return nil }
            counts[priority] += 1
        }
        return counts
    }

    private static func priorities(running: [Int]?, waiting: [Int]?) -> [String] {
        guard let running, let waiting else { return [] }
        let labels = [PhoneMessages.uiTaskPriorityUrgent(), PhoneMessages.uiTaskPriorityHigh(),
                      PhoneMessages.uiTaskPriorityNormal(), PhoneMessages.uiTaskPriorityLow()]
        func line(_ state: String, _ counts: [Int]) -> String {
            let each = labels.enumerated().map { "\($0.element): \(count(counts[$0.offset]))" }
            return "\(state) · \(PhoneMessages.uiTaskFactsPriority()): \(each.joined(separator: " · "))"
        }
        return [line(PhoneMessages.crewSummaryRunning(), running), line(PhoneMessages.cardLastPartWaiting(), waiting)]
    }

    private static func amount(_ value: Double) -> String {
        let format = NumberFormatter()
        format.locale = PhoneFormats.locale
        format.numberStyle = .decimal
        format.maximumFractionDigits = 1
        return format.string(from: NSNumber(value: value)) ?? String(value)
    }

    private static func count(_ value: Int) -> String {
        NumberFormatter.localizedString(from: NSNumber(value: value), number: .decimal)
    }
}

/// Reads Resources while Settings → Devices shows, as the computer's own Resources does while it shows: the
/// computer's permission and reading, and the other computers' reports, every `PhoneResourceContract.refreshMs`,
/// never two of either at once. The computer's live word that a permission changed clears what it covered before
/// anything is read again; leaving the page, or the computer going out of reach, clears everything.
@MainActor @Observable public final class PhoneResources {
    public private(set) var summary: PhoneResourceSummary

    @ObservationIgnored private let session: ReadOnlySession
    @ObservationIgnored private var hold = PhoneResourceHold()
    @ObservationIgnored private let origin = ContinuousClock.now
    @ObservationIgnored private var following = false
    @ObservationIgnored private var expiry: Task<Void, Never>?
    public init(session: ReadOnlySession) {
        self.session = session
        summary = PhoneResourceHold.waiting(homeName: session.mac.name)
    }

    /// Reads until cancelled. The sample has no computer to read, so its page says the reading is unavailable.
    public func follow() async {
        guard !session.isSample else { return }
        await follow(read: { [session] channel in try? await session.request(channel, as: PhoneJSON.self) },
                     wait: { try? await Task.sleep(for: .milliseconds(PhoneResourceContract.refreshMs)) })
    }

    // Each reader has its own one-place mailbox. Ticks and pushes coalesce even during a slow request.
    func follow(read: @escaping @MainActor (PhoneRequest) async -> PhoneJSON?, wait: @MainActor () async -> Void) async {
        guard !following else { return }
        following = true
        let home = AsyncStream<Void>.makeStream(bufferingPolicy: .bufferingNewest(1))
        let work = AsyncStream<Void>.makeStream(bufferingPolicy: .bufferingNewest(1))
        defer {
            session.onResourceContact = nil
            session.onResourcesHeard = nil
            following = false
            clear()
        }
        func refresh() {
            guard session.contact == "in-reach" else { return }
            home.continuation.yield(())
            work.continuation.yield(())
        }
        session.onResourceContact = { [weak self] connected in
            guard let self else { return }
            guard connected else { self.clear(); return }
            self.render()
            refresh()
        }
        session.onResourcesHeard = { [weak self] channel, payload in
            guard let self, self.session.contact == "in-reach" else { return }
            if channel == PhoneResourceContract.permissionLive, case .bool(let enabled) = payload {
                self.hold.heardPermission(enabled)
                home.continuation.yield(())
            } else if channel == PhoneResourceContract.reportsLive {
                self.hold.heardReports(payload)
                work.continuation.yield(())
            }
            self.render()
        }
        async let homes: Void = readHome(home.stream, read: read)
        async let reports: Void = readWork(work.stream, read: read)
        while !Task.isCancelled {
            refresh()
            await wait()
        }
        home.continuation.finish()
        work.continuation.finish()
        _ = await (homes, reports)
    }

    private func clear() {
        hold.clear()
        expiry?.cancel()
        expiry = nil
        summary = PhoneResourceHold.waiting(homeName: session.mac.name)
    }

    private func readHome(_ ticks: AsyncStream<Void>, read: @MainActor (PhoneRequest) async -> PhoneJSON?) async {
        for await _ in ticks where session.contact == "in-reach" && !Task.isCancelled {
            let generation = hold.homeGeneration
            let permission = await read(.homeResourcePermission)
            guard generation == hold.homeGeneration, !Task.isCancelled else { continue }
            let enabled: Bool? = if case .bool(let value) = permission { value } else { nil }
            hold.readPermission(enabled, generation: generation)
            if enabled == true {
                let asked = now()
                let answer = await read(.homeResource)
                hold.readHome(answer, askedAt: asked, generation: generation)
            }
            if generation == hold.homeGeneration { render() }
        }
    }

    private func readWork(_ ticks: AsyncStream<Void>, read: @MainActor (PhoneRequest) async -> PhoneJSON?) async {
        for await _ in ticks where session.contact == "in-reach" && !Task.isCancelled {
            let generation = hold.workGeneration
            let asked = now()
            let answer = await read(.privateResources)
            guard generation == hold.workGeneration else { continue }
            hold.readReports(answer, askedAt: asked, generation: generation)
            render()
        }
    }

    private func now() -> Double {
        let elapsed = ContinuousClock.now - origin
        return Double(elapsed.components.seconds) * 1000 + Double(elapsed.components.attoseconds) / 1e15
    }

    private func render() {
        let shown = hold.summary(homeName: session.mac.name, computers: session.computers, now: now())
        if shown != summary { summary = shown }
        expiry?.cancel()
        guard let wait = shown.nextExpiryMs else { expiry = nil; return }
        expiry = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(Int(wait.rounded(.up)) + 1))
            guard !Task.isCancelled else { return }
            self?.render()
        }
    }
}
