import { useEffect, useRef, useState } from "react";
import { Copy } from "lucide-react";
import { fetchDiagnostics, fetchTimeline } from "./api";
import { Modal } from "./FileActions";
import { t } from "./i18n";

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
      .catch((e: Error) => setText(t("Could not read the diagnostics: {error}", { error: e.message })));
  }, []);

  useEffect(() => {
    if (showLog && !log) fetchTimeline().then(setLog, (e: Error) => setLog([t("Could not read the log: {error}", { error: e.message })]));
  }, [showLog, log]);

  function copy() {
    box.current?.select();
    setCopied(document.execCommand("copy"));
  }

  const find = search.toLowerCase();
  return (
    <Modal label={t("Report a bug")} onClose={onClose}>
      <h2>{t("Report a bug")}</h2>
      <div className="kinds" aria-label={t("Show")}>
        <button aria-pressed={!showLog} onClick={() => setShowLog(false)}>{t("Report")}</button>
        <button aria-pressed={showLog} onClick={() => setShowLog(true)}>{t("Log")}</button>
      </div>
      {showLog ? (
        <>
          <p className="warning-text">{t("Haul's log and the console's, oldest first. Console lines are stamped when Haul sees them, up to 20 s late.")}</p>
          <input type="search" placeholder={t("Search the log")} aria-label={t("Search the log")} value={search} onChange={(e) => setSearch(e.target.value)} />
          <textarea
            className="report"
            readOnly
            value={log ? log.filter((line) => line.toLowerCase().includes(find)).join("\n") : t("Loading…")}
            aria-label={t("Log")}
          />
        </>
      ) : (
        <>
          <p className="warning-text">
            {t("Paste this into a new issue at")} <a href={ISSUES} target="_blank" rel="noopener noreferrer">github.com/Dang3rZone/Haul</a>{t(", with what you did and what happened.")}
          </p>
          <textarea ref={box} className="report" readOnly value={text} aria-label={t("Diagnostics")} />
        </>
      )}
      <div className="modal-buttons">
        <button onClick={onClose}>{t("Close")}</button>
        {!showLog && (
          <button className="primary" onClick={copy} disabled={!text}>
            <Copy aria-hidden="true" />
            {copied ? t("Copied") : t("Copy")}
          </button>
        )}
      </div>
    </Modal>
  );
}
