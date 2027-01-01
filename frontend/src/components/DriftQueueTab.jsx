import React, { useState, useMemo } from "react";
import { Check, Edit3, X, RotateCcw, FileCode, CheckCircle2, AlertTriangle, Sparkles } from "lucide-react";
import DiffViewer from "./DiffViewer.jsx";

const FILTERS = ["All", "Pending", "Structural", "Semantic", "Accepted", "Edited", "Rejected"];

export default function DriftQueueTab({ scan, onUpdateDrift, updatingId }) {
  const [filter, setFilter] = useState("All");
  const [fileFilter, setFileFilter] = useState("all");
  const [editingId, setEditingId] = useState(null);
  const [draftDiff, setDraftDiff] = useState("");

  const drifts = scan?.drift_reports || [];

  const uniqueFiles = useMemo(() => {
    const s = new Set(drifts.map((d) => d.source_file).filter(Boolean));
    return Array.from(s).sort();
  }, [drifts]);

  const counts = useMemo(() => {
    return {
      All: drifts.length,
      Pending: drifts.filter((d) => d.status === "pending").length,
      Structural: drifts.filter((d) => d.drift_type === "structural").length,
      Semantic: drifts.filter((d) => d.drift_type === "semantic").length,
      Accepted: drifts.filter((d) => d.status === "accepted").length,
      Edited: drifts.filter((d) => d.status === "edited").length,
      Rejected: drifts.filter((d) => d.status === "rejected").length,
    };
  }, [drifts]);

  const filtered = useMemo(() => {
    return drifts.filter((d) => {
      if (fileFilter !== "all" && d.source_file !== fileFilter) return false;
      switch (filter) {
        case "Pending":
          return d.status === "pending";
        case "Structural":
          return d.drift_type === "structural";
        case "Semantic":
          return d.drift_type === "semantic";
        case "Accepted":
          return d.status === "accepted";
        case "Edited":
          return d.status === "edited";
        case "Rejected":
          return d.status === "rejected";
        default:
          return true;
      }
    });
  }, [drifts, filter, fileFilter]);

  function startEdit(drift) {
    setEditingId(drift.report_id);
    setDraftDiff(drift.edited_diff || drift.suggested_diff || "");
  }

  async function saveEdit(reportId) {
    await onUpdateDrift(reportId, "edited", draftDiff);
    setEditingId(null);
    setDraftDiff("");
  }

  return (
    <div>
      <div className="filter-bar">
        <div className="filter-pills">
          {FILTERS.map((f) => (
            <button
              key={f}
              className={`filter-pill ${filter === f ? "active" : ""}`}
              onClick={() => setFilter(f)}
            >
              {f} ({counts[f] ?? 0})
            </button>
          ))}
        </div>

        {uniqueFiles.length > 1 && (
          <select
            className="text-input"
            style={{ flex: "0 0 auto", minWidth: 180, padding: "6px 10px", fontSize: "0.78rem" }}
            value={fileFilter}
            onChange={(e) => setFileFilter(e.target.value)}
          >
            <option value="all">All files ({uniqueFiles.length})</option>
            {uniqueFiles.map((f) => (
              <option key={f} value={f}>
                {f}
              </option>
            ))}
          </select>
        )}
      </div>

      {filtered.length === 0 ? (
        <div className="empty-state">
          <CheckCircle2 size={34} color="#10b981" />
          <h3>No drift items in this view</h3>
          <p>
            {drifts.length === 0
              ? "Your code and documentation are fully aligned!"
              : "Try switching filter pills to inspect other drift findings."}
          </p>
        </div>
      ) : (
        <div className="drift-list">
          {filtered.map((d) => {
            const isEditing = editingId === d.report_id;
            const isBusy = updatingId === d.report_id;
            const confPct = Math.round((Number(d.confidence) || 0) * 100);
            const activeDiff = d.status === "edited" && d.edited_diff ? d.edited_diff : d.suggested_diff;

            return (
              <article key={d.report_id} className="drift-card">
                <div className="drift-card-header">
                  <div>
                    <div className="drift-badges">
                      <span className={`badge ${d.drift_type === "structural" ? "badge-structural" : "badge-semantic"}`}>
                        {d.drift_type === "structural" ? <AlertTriangle size={11} /> : <Sparkles size={11} />}
                        {d.drift_type}
                      </span>
                      <span className={`badge badge-${d.status}`}>{d.status}</span>
                      <span className="status-chip" style={{ padding: "2px 8px", fontSize: "0.7rem" }}>
                        Confidence: {confPct}%
                      </span>
                      <span className="mono" style={{ fontSize: "0.72rem", color: "#64748b" }}>
                        {d.report_id}
                      </span>
                    </div>
                    <h3 className="drift-title">{d.verdict}</h3>
                  </div>

                  <div className="drift-file-meta">
                    <span className="mono" style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                      <FileCode size={13} color="#818cf8" />
                      {d.source_file}
                    </span>
                    {Array.isArray(d.cited_lines) && d.cited_lines.length > 0 && (
                      <span className="status-chip" style={{ padding: "2px 8px", fontSize: "0.7rem" }}>
                        Lines: {d.cited_lines.join(", ")}
                      </span>
                    )}
                  </div>
                </div>

                <p className="drift-reason">{d.reason}</p>

                {isEditing ? (
                  <div className="edit-diff-box">
                    <label style={{ fontSize: "0.76rem", color: "#c084fc", fontWeight: 600 }}>
                      Customize Proposed Diff (saved to MongoDB):
                    </label>
                    <textarea
                      className="edit-diff-textarea"
                      value={draftDiff}
                      onChange={(e) => setDraftDiff(e.target.value)}
                    />
                    <div className="drift-action-buttons">
                      <button className="btn btn-sm btn-primary" disabled={isBusy} onClick={() => saveEdit(d.report_id)}>
                        <Check size={14} /> Save Edited Diff
                      </button>
                      <button className="btn btn-sm btn-ghost" onClick={() => setEditingId(null)}>
                        <X size={14} /> Cancel
                      </button>
                    </div>
                  </div>
                ) : (
                  <DiffViewer diff={activeDiff} />
                )}

                {!isEditing && (
                  <div className="drift-actions">
                    <span style={{ fontSize: "0.74rem", color: "#64748b" }}>
                      {d.status === "edited"
                        ? "Custom diff saved — awaiting apply to repository."
                        : d.status === "accepted"
                          ? "Approved for documentation update."
                          : d.status === "rejected"
                            ? "Dismissed by reviewer."
                            : "Human review required before applying documentation changes."}
                    </span>

                    <div className="drift-action-buttons">
                      <button
                        className="btn btn-sm btn-accept"
                        disabled={isBusy || d.status === "accepted"}
                        onClick={() => onUpdateDrift(d.report_id, "accepted")}
                      >
                        <Check size={14} /> Accept
                      </button>
                      <button
                        className="btn btn-sm btn-edit"
                        disabled={isBusy}
                        onClick={() => startEdit(d)}
                      >
                        <Edit3 size={14} /> Edit
                      </button>
                      <button
                        className="btn btn-sm btn-reject"
                        disabled={isBusy || d.status === "rejected"}
                        onClick={() => onUpdateDrift(d.report_id, "rejected")}
                      >
                        <X size={14} /> Reject
                      </button>
                      {d.status !== "pending" && (
                        <button
                          className="btn btn-sm btn-ghost"
                          disabled={isBusy}
                          onClick={() => onUpdateDrift(d.report_id, "pending")}
                          title="Reset status to pending"
                        >
                          <RotateCcw size={13} /> Reset
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
