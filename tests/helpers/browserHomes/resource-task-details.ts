import { openDatabase } from "../../../src/core/storage/db";
import { seedTask } from "../../../src/core/tasks/seedTask";
import { TaskService } from "../../../src/core/tasks/taskService";
import type { HomeRead } from "../browserFreshHome";

export const asked: HomeRead[] = [["inf:tasks:detail", ["index"]]];

/** SCR-50: the waiting run belongs to the same task the record opens. */
export default function seed(userDataDir: string) {
  const db = openDatabase(userDataDir);
  try {
    seedTask(new TaskService({ db, strict: true }), {
      id: "index",
      title: "Index the project",
      status: "queued",
      startPolicy: "on-request",
    });
  } finally {
    db.close();
  }
}
