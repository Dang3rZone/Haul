import { useCallback, useEffect, useRef, useState } from "react";
import { Truck } from "lucide-react";
import { baseName, cancelTask, fetchTasks, type Task } from "./api";
import { formatBytes } from "./format";
import { t } from "./i18n";

/** A task with its copy speed in bytes per second, once two polls have measured it. */
type Shown = Task & { rate?: number };

const active = (task: Task) => task.state === "queued" || task.state === "running";
const ended = (state: Task["state"] | undefined) => state !== undefined && state !== "queued" && state !== "running";

/** How long a finished move stays in the panel. Failed and canceled ones stay until dismissed. */
export const DONE_VISIBLE_MS = 3000;

/** Polls the task list every second while a move is queued or running, or while `uploading` (an upload's task
 * shows up once its request reaches Haul), and calls `onFinished` when a move ends so the lists can refresh. */
export function useTasks(onFinished: (ended: Task[]) => void, uploading = false) {
  const [tasks, setTasks] = useState<Shown[]>([]);
  const [hidden, setHidden] = useState<Set<number>>(new Set());
  const [said, setSaid] = useState("");
  const known = useRef<Map<number, Task["state"]> | null>(null);
  const samples = useRef(new Map<number, { done: number; at: number; rate?: number }>());

  const refresh = useCallback(async () => {
    const latest = await fetchTasks().catch(() => null);
    if (!latest) return;
    const before = known.current;
    known.current = new Map(latest.map((t) => [t.id, t.state]));
    // Speed from how far each running task got since the last poll, smoothed so one slow second doesn't swing it.
    const now = Date.now();
    const last = samples.current;
    samples.current = new Map();
    for (const t of latest) {
      if (t.state !== "running") continue;
      const p = last.get(t.id);
      const instant = p && now > p.at ? ((t.done - p.done) * 1000) / (now - p.at) : undefined;
      const rate = !p || instant === undefined ? undefined : p.rate === undefined ? instant : p.rate * 0.7 + instant * 0.3;
      samples.current.set(t.id, { done: t.done, at: now, rate });
    }
    setTasks(latest.map((t) => ({ ...t, rate: samples.current.get(t.id)?.rate })));
    if (!before) {
      // Moves that ended before the page opened stay out of the way.
      setHidden(new Set(latest.filter((t) => !active(t)).map((t) => t.id)));
      return;
    }
    // A same drive move can end before the first poll, so a task first seen already ended counts too.
    const finished = latest.filter((t) => !active(t) && !ended(before.get(t.id)));
    if (!finished.length) return;
    onFinished(finished);
    // For the live region: what finished, and why a task failed. A cancel was the user's own doing.
    const told = finished.filter((t) => t.state !== "canceled").map(announce);
    if (told.length) setSaid(told.join(". "));
  }, [onFinished]);

  const dismiss = useCallback((id: number) => setHidden((h) => new Set(h).add(id)), []);

  // Picks up moves still running after a page reload.
  useEffect(() => {
    refresh();
  }, [refresh]);

  useEffect(() => {
    if (!tasks.some(active) && !uploading) return;
    const timer = setTimeout(refresh, 1000);
    return () => clearTimeout(timer);
  }, [tasks, refresh, uploading]);

  useEffect(() => {
    const done = tasks.filter((t) => t.state === "done" && !hidden.has(t.id)).map((t) => t.id);
    if (!done.length) return;
    const timer = setTimeout(() => setHidden((h) => new Set([...h, ...done])), DONE_VISIBLE_MS);
    return () => clearTimeout(timer);
  }, [tasks, hidden]);

  return { tasks: tasks.filter((t) => !hidden.has(t.id)), refresh, dismiss, said };
}

type Props = { tasks: Shown[]; onCancel: () => void; onDismiss: (id: number) => void };

const NAMED: Record<string, string> = { "remove languages": "Remove languages {name}", "put back languages": "Put back languages {name}", install: "Install {name}" };
/** "Game → /mnt/usb0", "Copy Game → /mnt/usb0", "Upload Game.pkg → /data", "Delete Game", "Remove languages Game" or "Install Game.pkg". */
const title = (task: Task) =>
  task.kind && NAMED[task.kind]
    ? t(NAMED[task.kind], { name: baseName(task.from) })
    : task.kind === "delete" || !task.to
    ? t("Delete {name}", { name: baseName(task.from) })
    : `${task.kind === "copy" ? `${t("Copy")} ` : task.kind === "upload" ? `${t("Upload")} ` : ""}${baseName(task.from)} → ${task.to.slice(0, task.to.lastIndexOf("/"))}`;

/** "Delete Game finished" or "Delete Game failed: reason", read out by screen readers (#227). */
const announce = (task: Task) =>
  task.state === "done" ? t("{task} finished", { task: title(task) }) : task.error ? t("{task} failed: {reason}", { task: title(task), reason: task.error }) : t("{task} failed", { task: title(task) });

/** "85.0 MB/s · 3 min left" for a running copy whose speed is known. */
function speed(task: Shown) {
  if (!task.rate || task.total <= 0) return null;
  const left = (task.total - task.done) / task.rate;
  const min = Math.ceil(left / 60);
  const time = left < 60 ? t("under a minute") : min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${min % 60} min`;
  return `${formatBytes(task.rate)}/s · ${t("{time} left", { time })}`;
}

/** English, shown through t(). */
const STATE: Record<Task["state"], string> = { queued: "Waiting", running: "", done: "Done", failed: "Failed", canceled: "Canceled" };

export function Tasks({ tasks, onCancel, onDismiss }: Props) {
  if (tasks.length === 0) return null;
  return (
    <section className="tasks" aria-label={t("Moves")}>
      {[...tasks].reverse().map((task) => {
        const pct = task.total > 0 ? Math.floor((task.done / task.total) * 100) : 0;
        const rate = task.state === "running" && speed(task);
        return (
          <div key={task.id} className={`task ${task.state}`}>
            <Truck className="task-icon" aria-hidden="true" />
            <span className="task-title">{title(task)}</span>
            <span className="state">{task.state === "running" ? `${pct}%` : t(STATE[task.state])}</span>
            {active(task) && (
              <span className="bar" aria-hidden="true">
                <span style={{ width: `${task.state === "running" ? pct : 0}%` }} />
              </span>
            )}
            {rate && <span className="speed">{rate}</span>}
            {task.error && <span className="error">{task.error}</span>}
            {active(task) && (
              <button onClick={() => cancelTask(task.id).finally(onCancel)} aria-label={t("Cancel {name}", { name: baseName(task.from) })}>
                {t("Cancel")}
              </button>
            )}
            {(task.state === "failed" || task.state === "canceled") && (
              <button onClick={() => onDismiss(task.id)} aria-label={t("Dismiss {name}", { name: baseName(task.from) })}>
                {t("Dismiss")}
              </button>
            )}
          </div>
        );
      })}
    </section>
  );
}
