import { useCallback, useEffect, useRef, useState } from "react";
import { Truck } from "lucide-react";
import { baseName, cancelTask, fetchTasks, type Task } from "./api";

const active = (task: Task) => task.state === "queued" || task.state === "running";
const ended = (state: Task["state"] | undefined) => state !== undefined && state !== "queued" && state !== "running";

/** How long a finished move stays in the panel. Failed and canceled ones stay until dismissed. */
export const DONE_VISIBLE_MS = 3000;

/** Polls the task list every second while a move is queued or running, and calls `onFinished`
 * when a move ends so the lists can refresh. */
export function useTasks(onFinished: () => void) {
  const [tasks, setTasks] = useState<Task[]>([]);
  const [hidden, setHidden] = useState<Set<number>>(new Set());
  const known = useRef<Map<number, Task["state"]> | null>(null);

  const refresh = useCallback(async () => {
    const latest = await fetchTasks().catch(() => null);
    if (!latest) return;
    const before = known.current;
    known.current = new Map(latest.map((t) => [t.id, t.state]));
    setTasks(latest);
    if (!before) {
      // Moves that ended before the page opened stay out of the way.
      setHidden(new Set(latest.filter((t) => !active(t)).map((t) => t.id)));
      return;
    }
    // A same drive move can end before the first poll, so a task first seen already ended counts too.
    if (latest.some((t) => !active(t) && !ended(before.get(t.id)))) onFinished();
  }, [onFinished]);

  const dismiss = useCallback((id: number) => setHidden((h) => new Set(h).add(id)), []);

  // Picks up moves still running after a page reload.
  useEffect(() => {
    refresh();
  }, [refresh]);

  useEffect(() => {
    if (!tasks.some(active)) return;
    const timer = setTimeout(refresh, 1000);
    return () => clearTimeout(timer);
  }, [tasks, refresh]);

  useEffect(() => {
    const done = tasks.filter((t) => t.state === "done" && !hidden.has(t.id)).map((t) => t.id);
    if (!done.length) return;
    const timer = setTimeout(() => setHidden((h) => new Set([...h, ...done])), DONE_VISIBLE_MS);
    return () => clearTimeout(timer);
  }, [tasks, hidden]);

  return { tasks: tasks.filter((t) => !hidden.has(t.id)), refresh, dismiss };
}

type Props = { tasks: Task[]; onCancel: () => void; onDismiss: (id: number) => void };

/** "Game → /mnt/usb0", "Copy Game → /mnt/usb0" or "Delete Game". */
const title = (task: Task) =>
  task.kind === "delete" || !task.to
    ? `Delete ${baseName(task.from)}`
    : `${task.kind === "copy" ? "Copy " : ""}${baseName(task.from)} → ${task.to.slice(0, task.to.lastIndexOf("/"))}`;

const STATE: Record<Task["state"], string> = { queued: "Waiting", running: "", done: "Done", failed: "Failed", canceled: "Canceled" };

export function Tasks({ tasks, onCancel, onDismiss }: Props) {
  if (tasks.length === 0) return null;
  return (
    <section className="tasks" aria-label="Moves">
      {[...tasks].reverse().map((task) => {
        const pct = task.total > 0 ? Math.floor((task.done / task.total) * 100) : 0;
        return (
          <div key={task.id} className={`task ${task.state}`}>
            <Truck className="task-icon" aria-hidden="true" />
            <span className="task-title">{title(task)}</span>
            <span className="state">{task.state === "running" ? `${pct}%` : STATE[task.state]}</span>
            {active(task) && (
              <span className="bar" aria-hidden="true">
                <span style={{ width: `${task.state === "running" ? pct : 0}%` }} />
              </span>
            )}
            {task.error && <span className="error">{task.error}</span>}
            {active(task) && (
              <button onClick={() => cancelTask(task.id).finally(onCancel)} aria-label={`Cancel ${baseName(task.from)}`}>
                Cancel
              </button>
            )}
            {(task.state === "failed" || task.state === "canceled") && (
              <button onClick={() => onDismiss(task.id)} aria-label={`Dismiss ${baseName(task.from)}`}>
                Dismiss
              </button>
            )}
          </div>
        );
      })}
    </section>
  );
}
