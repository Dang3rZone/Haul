import { useCallback, useEffect, useRef, useState } from "react";
import { baseName, cancelTask, fetchTasks, type Task } from "./api";

const active = (task: Task) => task.state === "queued" || task.state === "running";

/** Polls the task list every second while a move is queued or running, and calls `onFinished`
 * when a move stops so the lists can refresh. */
export function useTasks(onFinished: () => void) {
  const [tasks, setTasks] = useState<Task[]>([]);
  const activeIds = useRef(new Set<number>());

  const refresh = useCallback(async () => {
    const latest = await fetchTasks().catch(() => null);
    if (!latest) return;
    const stillActive = new Set(latest.filter(active).map((t) => t.id));
    const stopped = [...activeIds.current].some((id) => !stillActive.has(id));
    activeIds.current = stillActive;
    setTasks(latest);
    if (stopped) onFinished();
  }, [onFinished]);

  // Picks up moves still running after a page reload.
  useEffect(() => {
    refresh();
  }, [refresh]);

  useEffect(() => {
    if (!tasks.some(active)) return;
    const timer = setTimeout(refresh, 1000);
    return () => clearTimeout(timer);
  }, [tasks, refresh]);

  return { tasks, refresh };
}

export function Tasks({ tasks, onCancel }: { tasks: Task[]; onCancel: () => void }) {
  if (tasks.length === 0) return null;
  return (
    <section className="tasks" aria-label="Moves">
      {[...tasks].reverse().map((task) => (
        <div key={task.id} className="task">
          <span>
            {baseName(task.from)} → {task.to.slice(0, task.to.lastIndexOf("/"))}
          </span>
          <span className="state">
            {task.state === "running" && task.total > 0 ? `${Math.floor((task.done / task.total) * 100)}%` : task.state}
          </span>
          {task.error && <span className="error">{task.error}</span>}
          {active(task) && (
            <button onClick={() => cancelTask(task.id).finally(onCancel)} aria-label={`Cancel ${baseName(task.from)}`}>
              Cancel
            </button>
          )}
        </div>
      ))}
    </section>
  );
}
