package com.getinfinitary.kit

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonArray
import java.text.NumberFormat
import kotlin.math.ceil

/**
 * Resources in Settings → Devices (docs/android.md, "Resources in Devices"), the iPhone's `PhoneResourceSummary`: the
 * summary the computer's own Resources shows, limited to what each computer's reporting permission lets a paired view
 * read. The computer's own reading comes only while its home resource reporting is on, and another computer's reading
 * and priority counts only while that computer's own reporting permission is on; a withdrawn permission clears what it
 * covered at once.
 */
data class PhoneResourceSummary(val rows: List<Row>, val nextExpiryMs: Double?) {
    /**
     * One computer: `reading` is the measured CPU and memory, that the permission is off, or that the reading is
     * unavailable; `holds` how many declared holds are running, where the computer said so freshly; `priorities` the
     * running holds, then the waiting ones, counted by priority.
     */
    data class Row(val id: String, val name: String, val reading: String, val holds: String?, val priorities: List<String>)
}

/** What the phone holds of the computer's answers, and when it asked for each: the pure part of `PhoneResources`. */
class PhoneResourceHold {
    /** The computer's own reporting permission, or null while unknown or unread, as from a computer without it. */
    var permission: Boolean? = null; private set
    var home: JsonElement? = null; private set
    var homeAskedAt: Double? = null; private set
    var reports: List<JsonElement> = emptyList(); private set
    var reportsAskedAt: Double? = null; private set
    /** The authority revision the held reports share, null when they share none. */
    var authority: Double? = null; private set
    /** Raised by each change that makes an answer still on its way out of date. */
    var homeGeneration = 0; private set
    var workGeneration = 0; private set

    /** The computer said its own permission changed: whatever reading the phone holds or awaits is from before it. */
    fun heardPermission(enabled: Boolean) {
        permission = enabled
        home = null
        homeAskedAt = null
        homeGeneration += 1
    }

    /** The computer's permission answer, read under `generation`. */
    fun readPermission(enabled: Boolean?, generation: Int) {
        if (generation != homeGeneration) return
        permission = enabled
        if (enabled != true) { home = null; homeAskedAt = null }
    }

    /** The computer's own reading, asked at `askedAt` under `generation`, or null when it could not be read. */
    fun readHome(answer: JsonElement?, askedAt: Double, generation: Int) {
        if (generation != homeGeneration) return
        home = answer
        homeAskedAt = answer?.let { askedAt }
    }

    /**
     * The computer's live word that the other computers' reports changed. A new authority revision, or none, means a
     * permission or session changed, so every held report goes at once; the phone then reads them again.
     */
    fun heardReports(live: JsonElement?) {
        val revision = revision(live.list)
        if (revision == null || revision != authority) {
            reports = emptyList()
            reportsAskedAt = null
            authority = revision
            workGeneration += 1
        }
    }

    /** The other computers' reports, asked at `askedAt` under `generation`, or null when they could not be read. */
    fun readReports(answer: JsonElement?, askedAt: Double, generation: Int) {
        if (generation != workGeneration) return
        reports = answer.list
        reportsAskedAt = answer?.let { askedAt }
        authority = answer?.let { revision(it.list) }
    }

    /** Everything goes, as when the page closes or the computer goes out of reach. */
    fun clear() {
        permission = null
        home = null
        homeAskedAt = null
        reports = emptyList()
        reportsAskedAt = null
        authority = null
        homeGeneration += 1
        workGeneration += 1
    }

    /**
     * The rows at `now`, on the same clock as the times asked: the computer first, under `homeName`, then each other
     * computer that runs work by its name. A reading counts only while its age plus the time since it was asked stays
     * under the computer's age limit, as the computer's Resources reckons it.
     */
    fun summary(homeName: String, computers: List<PhoneComputerPresence>, now: Double): PhoneResourceSummary {
        var next: Double? = null
        fun remaining(age: Double?, since: Double?): Double {
            if (age == null || since == null || age < 0 || now < since) return 0.0
            val left = PhoneResourceContract.maxAgeMs - age - (now - since)
            if (left > 0) next = minOf(next ?: left, left)
            return maxOf(left, 0.0)
        }
        val rows = mutableListOf<PhoneResourceSummary.Row>()
        val reading = home["reading"]
        val fresh = reading["status"].text == "fresh"
        val homeLeft = if (permission == true) remaining(if (fresh) reading["ageMs"].numeric else 0.0, homeAskedAt) else 0.0
        val load = if (homeLeft > 0 && home["load"]["status"].text == "fresh") {
            (home["load"]["runs"] as? JsonArray)?.takeIf { runs -> runs.all { it["state"].text == "running" || it["state"].text == "waiting" } }
        } else null
        rows += PhoneResourceSummary.Row(
            id = "",
            name = homeName,
            reading = when {
                permission == false -> PhoneMessages.`resourceReportingPermissionOff`()
                homeLeft > 0 && fresh -> measured(
                    idle = reading["observation"]["cpu"]["idleFraction"].numeric,
                    used = reading["memoryUsedBytes"].numeric,
                    total = reading["observation"]["memory"]["totalBytes"].numeric,
                )
                else -> PhoneMessages.`resourceDashboardUnavailable`()
            },
            holds = load?.let { runs -> PhoneMessages.`resourceDashboardHolds`(count(runs.count { it["state"].text == "running" })) },
            priorities = load?.let { priorities(counts(it, "running"), counts(it, "waiting")) } ?: emptyList(),
        )
        for (computer in computers) {
            if (computer.id.isEmpty()) continue
            val entry = reports.firstOrNull { it["deviceId"].text == computer.id }
            val report = entry["report"]
            val permitted = entry["enabled"].bool == true
            val reportLeft = if (permitted && report["status"].text == "sampled") remaining(entry["reportAgeMs"].numeric, reportsAskedAt) else 0.0
            val counts = entry["priorities"]
            val countsLeft = if (!permitted || counts.isNull) 0.0 else remaining(entry["prioritiesAgeMs"].numeric, reportsAskedAt)
            rows += PhoneResourceSummary.Row(
                id = computer.id,
                name = computer.name,
                reading = when {
                    entry["enabled"].bool == false -> PhoneMessages.`resourceReportingPermissionOff`()
                    reportLeft > 0 -> measured(
                        idle = report["idleFraction"].numeric,
                        used = report["memoryUsedBytes"].numeric,
                        total = report["memoryTotalBytes"].numeric,
                    )
                    else -> PhoneMessages.`resourceDashboardUnavailable`()
                },
                holds = null,
                priorities = if (countsLeft > 0) {
                    priorities(buckets(counts["running"]), buckets(counts["waiting"]))
                } else emptyList(),
            )
        }
        return PhoneResourceSummary(rows, next)
    }

    companion object {
        /** The summary before anything is read: the computer, its reading not yet known. */
        fun waiting(homeName: String): PhoneResourceSummary = PhoneResourceHold().summary(homeName, emptyList(), 0.0)

        private fun revision(reports: List<JsonElement>): Double? {
            val first = reports.firstOrNull()?.get("authorityRevision").numeric ?: return null
            return if (reports.all { it["authorityRevision"].numeric == first }) first else null
        }

        // Both bytes and counts are nonnegative safe integers on the wire.
        private fun whole(value: Double?): Long? = value?.takeIf { it in 0.0..9_007_199_254_740_991.0 && it % 1.0 == 0.0 }?.toLong()

        private fun measured(idle: Double?, used: Double?, total: Double?): String {
            if (idle == null || idle !in 0.0..1.0) return PhoneMessages.`resourceDashboardUnavailable`()
            val cpu = amount((1 - idle) * 100)
            if (used == null || total == null || whole(used) == null || whole(total) == null || total <= 0 || used > total) {
                return PhoneMessages.`resourceDashboardMemoryUnknown`(cpu)
            }
            return PhoneMessages.`resourceDashboardMeasured`(cpu, amount(used / 1_000_000_000), amount(total / 1_000_000_000))
        }

        private fun buckets(value: JsonElement?): List<Long>? = value.list.takeIf { it.size == 4 }
            ?.map { whole(it.numeric) ?: return null }

        /** A declared run's priority counts by its state: urgent, high, normal and low, a run with none counted normal. */
        private fun counts(runs: List<JsonElement>, state: String): List<Long>? {
            val counts = LongArray(4)
            for (run in runs) {
                if (run["state"].text != state) continue
                val priority = if (run["priority"] == null) 2 else whole(run["priority"].numeric)?.takeIf { it in 0..3 }?.toInt() ?: return null
                counts[priority] += 1
            }
            return counts.toList()
        }

        private fun priorities(running: List<Long>?, waiting: List<Long>?): List<String> {
            if (running == null || waiting == null) return emptyList()
            val labels = listOf(PhoneMessages.`uiTaskPriorityUrgent`(), PhoneMessages.`uiTaskPriorityHigh`(),
                PhoneMessages.`uiTaskPriorityNormal`(), PhoneMessages.`uiTaskPriorityLow`())
            fun line(state: String, counts: List<Long>): String {
                val each = labels.mapIndexed { index, label -> "$label: ${count(counts[index])}" }
                return "$state · ${PhoneMessages.`uiTaskFactsPriority`()}: ${each.joinToString(" · ")}"
            }
            return listOf(line(PhoneMessages.`crewSummaryRunning`(), running), line(PhoneMessages.`cardLastPartWaiting`(), waiting))
        }

        private fun amount(value: Double): String =
            NumberFormat.getNumberInstance(PhoneFormats.locale).apply { maximumFractionDigits = 1 }.format(value)

        private fun count(value: Number): String = NumberFormat.getIntegerInstance(PhoneFormats.locale).format(value)
    }
}

/**
 * Reads Resources while Settings → Devices shows, the iPhone's `PhoneResources`: the computer's permission and
 * reading, and the other computers' reports, every `PhoneResourceContract.refreshMs`, never two of either at once. The
 * computer's live word that a permission changed clears what it covered before anything is read again; leaving the
 * page, or the computer going out of reach, clears everything. Run `follow` on one thread, as the page's effect does.
 */
class PhoneResources(private val session: PhoneSession, private val elapsedMs: () -> Long) {
    private val _summary = MutableStateFlow(PhoneResourceHold.waiting(session.mac.value.name))
    val summary: StateFlow<PhoneResourceSummary> = _summary.asStateFlow()

    private val hold = PhoneResourceHold()
    private var scope: CoroutineScope? = null
    private var expiry: Job? = null

    /** Reads until cancelled. Each reader coalesces ticks and live updates into one pending refresh. */
    suspend fun follow() {
        if (session.isSample || scope != null) return
        try {
            coroutineScope {
                scope = this
                val home = Channel<Unit>(Channel.CONFLATED)
                val work = Channel<Unit>(Channel.CONFLATED)
                fun refresh() {
                    if (!session.resourcesInReach) return
                    home.trySend(Unit)
                    work.trySend(Unit)
                }
                session.onResourceContact = { connected ->
                    if (connected) { render(); refresh() } else clear()
                }
                session.onResourcesHeard = { channel, payload ->
                    if (session.resourcesInReach) {
                        when (channel) {
                            PhoneResourceContract.permissionLive -> payload.bool?.let {
                                hold.heardPermission(it)
                                home.trySend(Unit)
                            }
                            PhoneResourceContract.reportsLive -> {
                                hold.heardReports(payload)
                                work.trySend(Unit)
                            }
                        }
                        render()
                    }
                }
                launch { for (tick in home) if (session.resourcesInReach) readHome() }
                launch { for (tick in work) if (session.resourcesInReach) readWork() }
                while (isActive) {
                    refresh()
                    delay(PhoneResourceContract.refreshMs.toLong())
                }
            }
        } finally {
            scope = null
            session.onResourceContact = null
            session.onResourcesHeard = null
            clear()
        }
    }

    private fun clear() {
        expiry?.cancel()
        expiry = null
        hold.clear()
        _summary.value = PhoneResourceHold.waiting(session.mac.value.name)
    }

    private suspend fun readHome() {
        val generation = hold.homeGeneration
        val enabled = answer(PhoneRequest.`homeResourcePermission`).bool
        if (generation != hold.homeGeneration) return
        hold.readPermission(enabled, generation)
        if (enabled == true) {
            val asked = now()
            hold.readHome(answer(PhoneRequest.`homeResource`), asked, generation)
        }
        if (generation == hold.homeGeneration) render()
    }

    private suspend fun readWork() {
        val generation = hold.workGeneration
        val asked = now()
        hold.readReports(answer(PhoneRequest.`privateResources`), asked, generation)
        if (generation == hold.workGeneration) render()
    }

    /** The computer's answer, or null when it could not be read; leaving the page still stops the read. */
    private suspend fun answer(channel: PhoneRequest): JsonElement? =
        try { session.ask(channel) } catch (cancelled: CancellationException) { throw cancelled } catch (_: Exception) { null }

    private fun now(): Double = elapsedMs().toDouble()

    private fun render() {
        val shown = hold.summary(session.mac.value.name, session.computers.value, now())
        _summary.value = shown
        expiry?.cancel()
        val wait = shown.nextExpiryMs ?: return
        expiry = scope?.launch {
            delay(ceil(wait).toLong() + 1)
            render()
        }
    }
}
