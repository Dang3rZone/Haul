import { useEffect, useRef, useState } from "react";
import { Copy } from "lucide-react";
import { fetchDiagnostics } from "./api";
import { Modal } from "./FileActions";

export const ISSUES = "https://github.com/Dang3rZone/Haul/issues/new?template=bug_report.yml";

/** The diagnostics report, ready to paste into a bug report. The clipboard API needs https, which Haul's
 * page isn't, so Copy selects the text and uses the browser's copy command. */
export function Report({ onClose }: { onClose: () => void }) {
  const [text, setText] = useState("");
  const [copied, setCopied] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    fetchDiagnostics()
      .then(setText)
      .catch((e: Error) => setText(`Could not read the diagnostics: ${e.message}`));
  }, []);

  function copy() {
    box.current?.select();
    setCopied(document.execCommand("copy"));
  }

  return (
    <Modal label="Report a bug" onClose={onClose}>
      <h2>Report a bug</h2>
      <p className="warning-text">
        Paste this into a new issue at <a href={ISSUES} target="_blank" rel="noopener noreferrer">github.com/Dang3rZone/Haul</a>, with what you did and what happened.
      </p>
      <textarea ref={box} className="report" readOnly value={text} aria-label="Diagnostics" />
      <div className="modal-buttons">
        <button onClick={onClose}>Close</button>
        <button className="primary" onClick={copy} disabled={!text}>
          <Copy aria-hidden="true" />
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
    </Modal>
  );
}
