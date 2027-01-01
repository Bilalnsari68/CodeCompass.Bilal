import React from "react";
import { Cpu, Hash, CheckCircle2, Zap } from "lucide-react";

export default function CodeUnitsTab({ scan }) {
  const codeUnits = (scan?.code_units || []).filter((u) => u.kind !== "error");
  const files = scan?.summary?.files || [];
  const skippedFiles = scan?.summary?.skipped_files || [];
  const fileHashes = scan?.file_hashes || {};

  // Build fallback list if summary.files isn't present
  const hashRows =
    files.length > 0
      ? files
      : Object.entries(fileHashes).map(([path, sha256]) => ({
          path,
          sha256,
          short_hash: String(sha256).slice(0, 12),
          status: skippedFiles.includes(path) ? "skipped" : "analyzed",
          line_count: "—",
          kind: path.endsWith(".py") ? "python" : path.endsWith(".md") ? "markdown" : "other",
        }));

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 22 }}>
      {/* Incremental SHA-256 Sync Status */}
      <section>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            marginBottom: 10,
            flexWrap: "wrap",
            gap: 8,
          }}
        >
          <h3 style={{ margin: 0, fontSize: "0.96rem", display: "flex", alignItems: "center", gap: 8 }}>
            <Hash size={16} color="#22d3ee" /> Incremental SHA-256 Sync Cache
          </h3>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <span className="badge badge-analyzed">
              <Zap size={11} /> Analyzed: {scan?.summary?.analyzed_files ?? hashRows.filter((f) => f.status === "analyzed").length}
            </span>
            <span className="badge badge-skipped">
              <CheckCircle2 size={11} /> Skipped (Cached): {skippedFiles.length}
            </span>
          </div>
        </div>

        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>File Path</th>
                <th>Type</th>
                <th>Lines</th>
                <th>SHA-256 Digest</th>
                <th>Sync Status</th>
              </tr>
            </thead>
            <tbody>
              {hashRows.map((f) => (
                <tr key={f.path}>
                  <td className="mono" style={{ fontWeight: 600 }}>
                    {f.path}
                  </td>
                  <td style={{ color: "#94a3b8", textTransform: "capitalize" }}>{f.kind}</td>
                  <td className="mono" style={{ color: "#94a3b8" }}>
                    {f.line_count}
                  </td>
                  <td className="mono" style={{ fontSize: "0.74rem", color: "#64748b" }} title={f.sha256}>
                    {f.short_hash || String(f.sha256 || "").slice(0, 12)}…
                  </td>
                  <td>
                    {f.status === "skipped" ? (
                      <span className="badge badge-skipped">Skipped (Unchanged)</span>
                    ) : (
                      <span className="badge badge-analyzed">Analyzed</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Extracted Python AST Units */}
      <section>
        <h3 style={{ margin: "0 0 10px", fontSize: "0.96rem", display: "flex", alignItems: "center", gap: 8 }}>
          <Cpu size={16} color="#818cf8" /> Extracted Python AST Code Units ({codeUnits.length})
        </h3>

        {codeUnits.length === 0 ? (
          <div className="empty-state">
            <Cpu size={32} color="#64748b" />
            <h3>No Python AST units extracted</h3>
            <p>Include one or more .py files in your scan to inspect functions, methods, and classes.</p>
          </div>
        ) : (
          <div className="unit-grid">
            {codeUnits.map((u) => (
              <div key={u.unit_id} className="unit-card">
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                  <span className="mono" style={{ fontWeight: 700, fontSize: "0.9rem" }}>
                    {u.qualified_name}
                  </span>
                  <span className={`badge ${u.is_public ? "badge-analyzed" : "badge-pending"}`}>
                    {u.kind}
                  </span>
                </div>

                <div className="mono" style={{ fontSize: "0.72rem", color: "#94a3b8" }}>
                  {u.source_file} · Lines {u.start_line}–{u.end_line}
                </div>

                <div className="unit-sig">{u.signature}</div>

                {u.docstring && (
                  <p style={{ margin: 0, fontSize: "0.79rem", color: "#cbd5e1", lineHeight: 1.45 }}>
                    {u.docstring.split("\n")[0]}
                  </p>
                )}

                <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 2 }}>
                  {u.return_annotation && (
                    <span className="status-chip" style={{ padding: "2px 7px", fontSize: "0.69rem" }}>
                      Returns: {u.return_annotation}
                    </span>
                  )}
                  {Array.isArray(u.raises) && u.raises.length > 0 && (
                    <span className="badge badge-semantic" style={{ fontSize: "0.66rem" }}>
                      Raises: {[...new Set(u.raises.map((r) => r.exception))].join(", ")}
                    </span>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
