import { formatNumber } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import { type LoadRun, loadPriority, loadWaitedWords } from "@shared/load";
import type { PrivateResourcePriorities } from "@shared/resources";
import { taskShortTitle } from "@shared/taskTitle";
import { TaskKeyLink } from "../cards/TaskKey";
import { useBoardTasks } from "../character/crew/useCrewBoard";

const labels = () => [
  m.uiTaskPriorityUrgent(),
  m.uiTaskPriorityHigh(),
  m.uiTaskPriorityNormal(),
  m.uiTaskPriorityLow(),
];
const stateLabel = (state: LoadRun["state"]) =>
  state === "running" ? m.crewSummaryRunning() : m.cardLastPartWaiting();

function waitReason(run: LoadRun) {
  if (run.reason === "pressure") return m.resourceDashboardPressure();
  if (run.reason === "unavailable") return m.resourceDashboardUnavailable();
  if (run.reason === "capacity")
    return run.free
      ? m.uiTaskResourceRunFree({
          processors: run.free.cpu,
          memory: formatNumber(run.free.memoryBytes / 1024 ** 3, { maximumFractionDigits: 2 }),
        })
      : m.resourceDashboardCapacity();
  return m.resourceDashboardAhead({ count: formatNumber(run.ahead) });
}

/** The existing task board supplies titles and keys, never a computer or inventory label. */
function Runs({ runs }: { runs: readonly LoadRun[] }) {
  const tasks = useBoardTasks();
  return (
    <div className="fm-resource-runs">
      {(["waiting", "running"] as const).map((state) =>
        runs
          .filter((run) => run.state === state)
          .map((run) => {
            const task = tasks.find((row) => row.id === run.taskId);
            return (
              <div key={run.id}>
                {task && (
                  <>
                    <TaskKeyLink task={task}>{task.key}</TaskKeyLink> {taskShortTitle(task)} ·{" "}
                  </>
                )}
                {stateLabel(state)} · {labels()[loadPriority(run.priority)]}
                {state === "waiting" && (
                  <>
                    {" "}
                    · {waitReason(run)}
                    {run.ageMs !== undefined && ` · ${loadWaitedWords(run.ageMs)}`}
                  </>
                )}
                <div>
                  {m.resourceDashboardDeclared({
                    cpu: formatNumber(run.demand.cpu),
                    memory: formatNumber(run.demand.memoryBytes / 1024 ** 3, {
                      maximumFractionDigits: 3,
                    }),
                  })}
                </div>
              </div>
            );
          }),
      )}
    </div>
  );
}

export function ResourceRunDetails({
  priorities,
  runs,
  name,
}: {
  priorities: PrivateResourcePriorities | undefined;
  runs: readonly LoadRun[] | undefined;
  name?: string | undefined;
}) {
  return (
    <>
      {runs && runs.length > 0 && <Runs runs={runs} />}
      {priorities &&
        (["running", "waiting"] as const).map((state) => (
          <div key={state}>
            {name ? `${name} · ` : null}
            {stateLabel(state)} · {m.uiTaskFactsPriority()}:{" "}
            {labels()
              .map((label, index) => `${label}: ${formatNumber(priorities[state][index] ?? 0)}`)
              .join(" · ")}
          </div>
        ))}
    </>
  );
}
