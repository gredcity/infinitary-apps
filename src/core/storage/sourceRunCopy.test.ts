import {
  copyFileSync,
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { DATABASE_VERSION, openDatabase, readDatabaseSnapshot } from "./db";
import { KnowledgeStore } from "./knowledgeStore";
import { recordPersistedFormat } from "./savedDataCompatibility";
import {
  formatChangeDue,
  keepRecordBeforeSourceRun,
  SOURCE_RUN_COPY_DIR,
  sourceRunCopyWarning,
} from "./sourceRunCopy";

/** A data folder the installed app left: its record with one task in it. */
function installedFolder(): string {
  const dir = scratchDir("infinitary-source-copy-");
  const db = openDatabase(dir);
  seedTask(new TaskService({ db, strict: true }), {
    id: "kept-task",
    title: "Write the release notes",
    status: "completed",
  });
  db.close();
  return dir;
}

describe("the copy a run from source keeps before it opens the person's record", () => {
  it("SCR-50 warns that the source-run copy does not restore Secrets", () => {
    expect(sourceRunCopyWarning("/copy", "/data")).toBe(
      "[data folder] Saved a copy of your record before this source run in /copy. To go back, quit Infinitary and restore its files to /data. This copy does not include Secrets; use a compatible Secrets recovery backup before going back.",
    );
  });
  // INF-5635's plan, piece 1: before pnpm dev first opens the installed app's
  // folder, it keeps a copy of the saved record to go back to.
  it("keeps the record as it stood, and no new copy while this build changes nothing in how it is saved", () => {
    const dir = installedFolder();
    const kept = keepRecordBeforeSourceRun(dir, copyFileSync);
    expect(kept).toBe(join(dir, SOURCE_RUN_COPY_DIR));
    const copy = openDatabase(kept as string);
    try {
      expect(new TaskService({ db: copy, strict: true }).get("kept-task")?.title).toBe(
        "Write the release notes",
      );
    } finally {
      copy.close();
    }
    // A later start keeps no new copy over the first.
    expect(keepRecordBeforeSourceRun(dir, copyFileSync)).toBeNull();
  });

  it("SCR-50 keeps the older format marker before upgrading owned sign-in storage", () => {
    const dir = installedFolder();
    const marker = join(dir, "saved-data-format.json");
    expect(keepRecordBeforeSourceRun(dir, copyFileSync)).toBe(join(dir, SOURCE_RUN_COPY_DIR));
    writeFileSync(marker, '{"schemaVersion":1,"revision":1}\n');
    const kept = keepRecordBeforeSourceRun(dir, copyFileSync);
    if (!kept) throw new Error("The previous record was not copied");
    expect(JSON.parse(readFileSync(join(kept, "saved-data-format.json"), "utf8"))).toEqual({
      schemaVersion: 1,
      revision: 1,
    });
    openDatabase(dir).close();
    expect(JSON.parse(readFileSync(marker, "utf8"))).toEqual({ schemaVersion: 1, revision: 2 });
    expect(JSON.parse(readFileSync(join(kept, "saved-data-format.json"), "utf8"))).toEqual({
      schemaVersion: 1,
      revision: 1,
    });
  });

  it("SCR-50 preserves the prior copy when an older format marker accompanies an unreadable database", () => {
    const dir = installedFolder();
    const kept = keepRecordBeforeSourceRun(dir, copyFileSync);
    if (!kept) throw new Error("Missing prior copy");
    const original = readFileSync(join(kept, "firstmate.db"));
    writeFileSync(join(dir, "saved-data-format.json"), '{"schemaVersion":1,"revision":1}\n');
    writeFileSync(join(dir, "firstmate.db"), "not a database");
    rmSync(join(dir, "firstmate.db-wal"), { force: true });
    expect(formatChangeDue(dir)).toBe(false);
    expect(keepRecordBeforeSourceRun(dir, copyFileSync)).toBeNull();
    expect(readFileSync(join(kept, "firstmate.db")).equals(original)).toBe(true);
  });

  it("SCR-50 preserves the prior copy when an older marker accompanies an unreadable knowledge collection", () => {
    const dir = installedFolder();
    KnowledgeStore.open(join(dir, "knowledge")).close();
    const kept = keepRecordBeforeSourceRun(dir, copyFileSync);
    if (!kept) throw new Error("Missing prior copy");
    const original = readFileSync(join(kept, "knowledge", "knowledge.db"));
    writeFileSync(join(dir, "saved-data-format.json"), '{"schemaVersion":1,"revision":1}\n');
    writeFileSync(join(dir, "knowledge", "knowledge.db"), "not a database");
    rmSync(join(dir, "knowledge", "knowledge.db-wal"), { force: true });
    expect(formatChangeDue(dir)).toBe(false);
    expect(keepRecordBeforeSourceRun(dir, copyFileSync)).toBeNull();
    expect(readFileSync(join(kept, "knowledge", "knowledge.db")).equals(original)).toBe(true);
  });

  it("SCR-50 preserves the prior copy when an unsupported marker accompanies an older database", () => {
    const dir = scratchDir("infinitary-source-copy-unsupported-");
    openDatabase(dir, DATABASE_VERSION - 1).close();
    const kept = keepRecordBeforeSourceRun(dir, copyFileSync);
    if (!kept) throw new Error("Missing prior copy");
    const original = readFileSync(join(kept, "firstmate.db"));
    writeFileSync(join(dir, "saved-data-format.json"), '{"schemaVersion":1,"revision":3}\n');
    expect(formatChangeDue(dir)).toBe(false);
    expect(keepRecordBeforeSourceRun(dir, copyFileSync)).toBeNull();
    expect(readFileSync(join(kept, "firstmate.db")).equals(original)).toBe(true);
  });

  it("copies again after a start that ended partway, keeping nothing it did not finish", () => {
    const dir = installedFolder();
    let copies = 0;
    expect(() =>
      keepRecordBeforeSourceRun(dir, (from, to) => {
        copies += 1;
        if (copies === 2) throw new Error("the disk filled up");
        copyFileSync(from, to);
      }),
    ).toThrow("the disk filled up");
    expect(existsSync(join(dir, SOURCE_RUN_COPY_DIR))).toBe(false);
    const kept = keepRecordBeforeSourceRun(dir, copyFileSync);
    expect(kept && readdirSync(kept)).toContain("firstmate.db");
    expect(readdirSync(dir)).not.toContain(`${SOURCE_RUN_COPY_DIR}.partial`);
  });

  it("keeps the knowledge collection's database and the format marker with the record", () => {
    const dir = installedFolder();
    recordPersistedFormat(dir);
    KnowledgeStore.open(join(dir, "knowledge")).close();
    const kept = keepRecordBeforeSourceRun(dir, copyFileSync) as string;
    expect(readdirSync(kept).sort()).toEqual([
      "firstmate.db",
      "knowledge",
      "saved-data-format.json",
    ]);
    expect(readdirSync(join(kept, "knowledge"))).toContain("knowledge.db");
  });

  // The review of piece 1 (F1): an empty first copy must not stand in for the
  // first real record a folder gets later.
  it("keeps nothing for a folder with no record yet, and keeps the first record it gets", () => {
    const dir = scratchDir("infinitary-source-copy-empty-");
    expect(keepRecordBeforeSourceRun(dir, copyFileSync)).toBeNull();
    expect(readdirSync(dir)).toEqual([]);
    const db = openDatabase(dir);
    seedTask(new TaskService({ db, strict: true }), {
      id: "later-task",
      title: "Moved in later",
      status: "completed",
    });
    db.close();
    const kept = keepRecordBeforeSourceRun(dir, copyFileSync);
    expect(kept && readdirSync(kept)).toContain("firstmate.db");
  });

  // The captain's answer on the review of piece 1 (F2, before-format-change):
  // copy again before a newer version changes how the data is saved.
  it("keeps a fresh copy, replacing the older one, before a build that would migrate the record", () => {
    const dir = scratchDir("infinitary-source-copy-older-");
    // A record an installed build one migration behind this one left.
    openDatabase(dir, DATABASE_VERSION - 1).close();
    expect(formatChangeDue(dir)).toBe(true);
    const appliedIn = (folder: string) =>
      readDatabaseSnapshot(
        join(folder, "firstmate.db"),
        (db) =>
          (db.prepare("SELECT MAX(version) AS v FROM schema_migrations").get() as { v: number }).v,
      );
    const first = keepRecordBeforeSourceRun(dir, copyFileSync);
    expect(first && appliedIn(first)).toBe(DATABASE_VERSION - 1);
    // A start that quit before opening the record copies again over the first.
    expect(keepRecordBeforeSourceRun(dir, copyFileSync)).toBe(first);
    expect(readdirSync(dir).filter((name) => name.startsWith(SOURCE_RUN_COPY_DIR))).toEqual([
      SOURCE_RUN_COPY_DIR,
    ]);
    // Once this build opened and migrated it, the next start keeps no new copy,
    // and the kept one is still the record from just before the migration.
    openDatabase(dir).close();
    expect(formatChangeDue(dir)).toBe(false);
    expect(keepRecordBeforeSourceRun(dir, copyFileSync)).toBeNull();
    expect(appliedIn(join(dir, SOURCE_RUN_COPY_DIR))).toBe(DATABASE_VERSION - 1);
  });

  // The review of the copy-again rule (NEW-A): a record nothing will migrate,
  // because it cannot be read, must not replace the last good copy.
  it("leaves the kept copy alone when the record cannot be read", () => {
    const dir = installedFolder();
    const kept = keepRecordBeforeSourceRun(dir, copyFileSync) as string;
    const good = readFileSync(join(kept, "firstmate.db"));
    writeFileSync(join(dir, "firstmate.db"), "not a database");
    rmSync(join(dir, "firstmate.db-wal"), { force: true });
    expect(formatChangeDue(dir)).toBe(false);
    expect(keepRecordBeforeSourceRun(dir, copyFileSync)).toBeNull();
    expect(readFileSync(join(kept, "firstmate.db")).equals(good)).toBe(true);
  });
});
