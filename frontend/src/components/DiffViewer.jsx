import React from "react";

export default function DiffViewer({ diff }) {
  if (!diff) return null;
  const lines = diff.split("\n");

  return (
    <div className="diff-box" role="region" aria-label="Unified diff preview">
      {lines.map((line, idx) => {
        let cls = "diff-ctx";
        if (line.startsWith("---") || line.startsWith("+++")) {
          cls = "diff-file";
        } else if (line.startsWith("@@")) {
          cls = "diff-hunk";
        } else if (line.startsWith("-")) {
          cls = "diff-del";
        } else if (line.startsWith("+")) {
          cls = "diff-add";
        }
        return (
          <div key={idx} className={`diff-line ${cls}`}>
            {line || " "}
          </div>
        );
      })}
    </div>
  );
}
