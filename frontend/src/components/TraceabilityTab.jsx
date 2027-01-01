import React, { useMemo, useState } from "react";
import { ArrowLeftRight, FileCode2, FileText, Eye, X } from "lucide-react";

export default function TraceabilityTab({ scan }) {
  const [selectedRowKey, setSelectedRowKey] = useState(null);

  const codeUnits = scan?.code_units || [];
  const docClaims = scan?.doc_claims || [];
  const traceLinks = scan?.trace_links || [];

  const unitMap = useMemo(() => new Map(codeUnits.map((u) => [u.unit_id, u])), [codeUnits]);
  const claimMap = useMemo(() => new Map(docClaims.map((c) => [c.claim_id, c])), [docClaims]);

  const rows = useMemo(() => {
    const linkedUnitIds = new Set(traceLinks.map((l) => l.unit_id));
    const linkedClaimIds = new Set(traceLinks.map((l) => l.claim_id));

    const result = traceLinks.map((l) => ({
      key: l.link_id,
      type: "linked",
      link: l,
      unit: unitMap.get(l.unit_id) || null,
      claim: claimMap.get(l.claim_id) || null,
      status: l.status,
      match_type: l.match_type,
      confidence: l.confidence,
    }));

    // Undocumented public code units
    for (const u of codeUnits) {
      if (
        !linkedUnitIds.has(u.unit_id) &&
        u.is_public &&
        ["function", "async_function", "class"].includes(u.kind)
      ) {
        result.push({
          key: `undoc:${u.unit_id}`,
          type: "undocumented",
          link: null,
          unit: u,
          claim: null,
          status: "undocumented",
          match_type: "none",
          confidence: 0,
        });
      }
    }

    // Ghost doc claims
    for (const c of docClaims) {
      if (!linkedClaimIds.has(c.claim_id)) {
        result.push({
          key: `ghost:${c.claim_id}`,
          type: "ghost",
          link: null,
          unit: null,
          claim: c,
          status: "ghost",
          match_type: "unmatched",
          confidence: 0,
        });
      }
    }

    return result;
  }, [codeUnits, docClaims, traceLinks, unitMap, claimMap]);

  const selectedRow = useMemo(
    () => rows.find((r) => r.key === selectedRowKey) || null,
    [rows, selectedRowKey]
  );

  return (
    <div>
      {selectedRow && (
        <div className="inspector">
          <div className="inspector-header">
            <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
              <ArrowLeftRight size={15} color="#818cf8" />
              Bidirectional Addressability Inspector —{" "}
              <span className="mono">
                {selectedRow.unit?.qualified_name || selectedRow.claim?.symbol_name}
              </span>
            </span>
            <button className="icon-btn" onClick={() => setSelectedRowKey(null)} title="Close inspector">
              <X size={16} />
            </button>
          </div>
          <div className="inspector-grid">
            <div className="inspector-pane">
              <div className="inspector-pane-title">
                <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                  <FileCode2 size={14} color="#22d3ee" />
                  Code Unit ({selectedRow.unit ? `${selectedRow.unit.source_file}:${selectedRow.unit.start_line}-${selectedRow.unit.end_line}` : "Missing"})
                </span>
                {selectedRow.unit && <span className="badge badge-analyzed">{selectedRow.unit.kind}</span>}
              </div>
              {selectedRow.unit?.source_snippet?.length ? (
                <div className="snippet-box">
                  {selectedRow.unit.source_snippet.map((sl) => (
                    <div
                      key={sl.line}
                      className={`snippet-line ${sl.line === selectedRow.unit.start_line ? "highlight" : ""}`}
                    >
                      <span className="snippet-ln">{sl.line}</span>
                      <span className="snippet-code">{sl.text}</span>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="snippet-box" style={{ padding: 14, color: "#fb7185" }}>
                  No matching Python AST symbol found in the codebase (possible removed/renamed symbol).
                </div>
              )}
            </div>

            <div className="inspector-pane">
              <div className="inspector-pane-title">
                <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                  <FileText size={14} color="#fbbf24" />
                  Doc Claim ({selectedRow.claim ? `${selectedRow.claim.source_file}:${selectedRow.claim.line_number}` : "Undocumented"})
                </span>
                {selectedRow.claim?.heading && (
                  <span style={{ fontSize: "0.7rem", color: "#64748b" }}>{selectedRow.claim.heading}</span>
                )}
              </div>
              {selectedRow.claim?.context_lines?.length ? (
                <div className="snippet-box">
                  {selectedRow.claim.context_lines.map((cl) => (
                    <div
                      key={cl.line}
                      className={`snippet-line ${cl.line === selectedRow.claim.line_number ? "highlight" : ""}`}
                    >
                      <span className="snippet-ln">{cl.line}</span>
                      <span className="snippet-code">{cl.text}</span>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="snippet-box" style={{ padding: 14, color: "#fbbf24" }}>
                  No documentation section links to this public Python unit yet.
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {rows.length === 0 ? (
        <div className="empty-state">
          <ArrowLeftRight size={34} color="#64748b" />
          <h3>No traceability entries found</h3>
          <p>Scan a repository with Python (.py) and Markdown (.md) files to generate bidirectional links.</p>
        </div>
      ) : (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Code Unit (Python AST)</th>
                <th style={{ width: 34, textAlign: "center" }}>↔</th>
                <th>Documentation Claim (Markdown)</th>
                <th>Match / Confidence</th>
                <th>Status</th>
                <th>Inspect</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const isSelected = row.key === selectedRowKey;
                return (
                  <tr
                    key={row.key}
                    className={isSelected ? "row-selected" : ""}
                    style={{ cursor: "pointer" }}
                    onClick={() => setSelectedRowKey(isSelected ? null : row.key)}
                  >
                    <td>
                      {row.unit ? (
                        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                          <span className="mono" style={{ fontWeight: 600, color: "#e2e8f0" }}>
                            {row.unit.qualified_name}
                          </span>
                          <span className="mono" style={{ fontSize: "0.72rem", color: "#94a3b8" }}>
                            {row.unit.source_file}:{row.unit.start_line}-{row.unit.end_line}
                          </span>
                          <span
                            className="mono"
                            style={{ fontSize: "0.71rem", color: "#67e8f9", wordBreak: "break-word" }}
                          >
                            {row.unit.signature}
                          </span>
                        </div>
                      ) : (
                        <span style={{ color: "#fb7185", fontSize: "0.78rem", fontStyle: "italic" }}>
                          Not found in .py source
                        </span>
                      )}
                    </td>

                    <td style={{ textAlign: "center", color: "#64748b" }}>
                      <ArrowLeftRight size={14} />
                    </td>

                    <td>
                      {row.claim ? (
                        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                          <span className="mono" style={{ fontWeight: 600, color: "#fde68a" }}>
                            {row.claim.source_file}:{row.claim.line_number}
                          </span>
                          <span style={{ fontSize: "0.78rem", color: "#cbd5e1", wordBreak: "break-word" }}>
                            {row.claim.raw_text.split("\n")[0]}
                          </span>
                          {row.claim.heading && (
                            <span style={{ fontSize: "0.7rem", color: "#64748b" }}>
                              Section: {row.claim.heading}
                            </span>
                          )}
                        </div>
                      ) : (
                        <span style={{ color: "#fbbf24", fontSize: "0.78rem", fontStyle: "italic" }}>
                          No Markdown claim found
                        </span>
                      )}
                    </td>

                    <td>
                      <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                        <span className="mono" style={{ fontSize: "0.74rem", color: "#cbd5e1" }}>
                          {row.match_type}
                        </span>
                        <span style={{ fontSize: "0.72rem", color: "#94a3b8" }}>
                          {row.confidence > 0 ? `${Math.round(row.confidence * 100)}%` : "—"}
                        </span>
                      </div>
                    </td>

                    <td>
                      {row.status === "synced" && <span className="badge badge-synced">Synced</span>}
                      {row.status === "drifted" && <span className="badge badge-drifted">Drifted</span>}
                      {row.status === "undocumented" && <span className="badge badge-undocumented">Undocumented</span>}
                      {row.status === "ghost" && <span className="badge badge-rejected">Ghost Doc</span>}
                    </td>

                    <td>
                      <button
                        className="btn btn-sm btn-ghost"
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelectedRowKey(isSelected ? null : row.key);
                        }}
                      >
                        <Eye size={13} /> {isSelected ? "Hide" : "View"}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
