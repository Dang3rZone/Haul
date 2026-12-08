import { useEffect, useRef, useState } from "react";
import { Copy } from "lucide-react";
import { fetchDiagnostics, fetchTimeline } from "./api";
import { Modal } from "./FileActions";

export const ISSUES = "https://github.com/Dang3rZone/Haul/issues/new?template=bug_report.yml";

/** The diagnostics report, ready to paste into a bug report, and the log: Haul's and the console's, merged by
 * time, with search. Console lines can carry account details, so they stay out of the report. The clipboard API
 * needs https, which Haul's page isn't, so Copy selects the text and uses the browser's copy command. */
/** `search` opens it on the Log, searched for it. */
export function Report({ search: initial = "", onClose }: { search?: string; onClose: () => void }) {
  const [text, setText] = useState("");
  const [copied, setCopied] = useState(false);
  const [showLog, setShowLog] = useState(initial !== "");
  const [log, setLog] = useState<string[] | null>(null);
  const [search, setSearch] = useState(initial);
  const box = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    fetchDiagnostics()
      .then(setText)
      .catch((e: Error) => setText(`Could not read the diagnostics: ${e.message}`));
  }, []);

  useEffect(() => {
    if (showLog && !log) fetchTimeline().then(setLog, (e: Error) => setLog([`Could not read the log: ${e.message}`]));
  }, [showLog, log]);

  function copy() {
    box.current?.select();
    setCopied(document.execCommand("copy"));
  }

  const find = search.toLowerCase();
  return (
    <Modal label="Report a bug" onClose={onClose}>
      <h2>Report a bug</h2>
      <div className="kinds" aria-label="Show">
        <button aria-pressed={!showLog} onClick={() => setShowLog(false)}>Report</button>
        <button aria-pressed={showLog} onClick={() => setShowLog(true)}>Log</button>
      </div>
      {showLog ? (
        <>
          <p className="warning-text">Haul's log and the console's, oldest first. Console lines are stamped when Haul sees them, up to 20 s late.</p>
          <input type="search" placeholder="Search the log" aria-label="Search the log" value={search} onChange={(e) => setSearch(e.target.value)} />
          <textarea
            className="report"
            readOnly
            value={log ? log.filter((line) => line.toLowerCase().includes(find)).join("\n") : "Loading…"}
            aria-label="Log"
          />
        </>
      ) : (
        <>
          <p className="warning-text">
            Paste this into a new issue at <a href={ISSUES} target="_blank" rel="noopener noreferrer">github.com/Dang3rZone/Haul</a>, with what you did and what happened.
          </p>
          <textarea ref={box} className="report" readOnly value={text} aria-label="Diagnostics" />
        </>
      )}
      <div className="modal-buttons">
        <button onClick={onClose}>Close</button>
        {!showLog && (
          <button className="primary" onClick={copy} disabled={!text}>
            <Copy aria-hidden="true" />
            {copied ? "Copied" : "Copy"}
          </button>
        )}
      </div>
    </Modal>
  );
}
