import React, { useEffect, useState, useCallback } from "react";
import {
  Compass,
  GitBranch,
  Play,
  Trash2,
  RefreshCw,
  AlertCircle,
  CheckCircle2,
  Code2,
  FileText,
  Link2,
  ShieldAlert,
  Sparkles,
  Activity,
  ChevronDown,
  ChevronUp,
  Loader2,
  Github,
  FlaskConical,
  Layers,
  Cpu,
} from "lucide-react";

import DriftQueueTab from "./components/DriftQueueTab.jsx";
import TraceabilityTab from "./components/TraceabilityTab.jsx";
import CodeUnitsTab from "./components/CodeUnitsTab.jsx";
import {
  SAMPLE_DEMO_REPO_ID,
  SAMPLE_DEMO_PY_PATH,
  SAMPLE_DEMO_MD_PATH,
  SAMPLE_DEMO_PY_CODE,
  SAMPLE_DEMO_MD_CODE,
} from "./data/sampleDemo.js";

const API_BASE = "http://127.0.0.1:5000";

function getHealthClass(score) {
  if (score >= 80) return "health-good";
  if (score >= 55) return "health-warn";
  return "health-bad";
}

function getHealthColor(score) {
  if (score >= 80) return "#10b981";
  if (score >= 55) return "#f59e0b";
  return "#f43f5e";
}

export default function App() {
  const [health, setHealth] = useState(null);
  const [repos, setRepos] = useState([]);
  const [activeScan, setActiveScan] = useState(null);
  const [loadingRepos, setLoadingRepos] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [updatingDriftId, setUpdatingDriftId] = useState(null);

  // Scan workspace state
  const [scanMode, setScanMode] = useState("demo"); // "github" | "demo"
  const [githubUrl, setGithubUrl] = useState("");
  const [forceRescan, setForceRescan] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);

  // Editable sandbox state
  const [demoRepoId, setDemoRepoId] = useState(SAMPLE_DEMO_REPO_ID);
  const [demoPyCode, setDemoPyCode] = useState(SAMPLE_DEMO_PY_CODE);
  const [demoMdCode, setDemoMdCode] = useState(SAMPLE_DEMO_MD_CODE);

  // Feedback state
  const [errorMsg, setErrorMsg] = useState("");
  const [scanNotice, setScanNotice] = useState(null); // { message, skipped_files }
  const [activeTab, setActiveTab] = useState("drifts"); // "drifts" | "trace" | "units"
  const [toast, setToast] = useState(null);

  const showToast = useCallback((text, kind = "info") => {
    setToast({ text, kind });
    window.setTimeout(() => {
      setToast((curr) => (curr?.text === text ? null : curr));
    }, 3400);
  }, []);

  const fetchHealth = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE}/api/health`);
      if (!res.ok) throw new Error("offline");
      const data = await res.json();
      setHealth(data);
    } catch {
      setHealth({ status: "offline", mongodb: { connected: false, state: "offline" } });
    }
  }, []);

  const fetchRepos = useCallback(async (selectFirstIfEmpty = false) => {
    setLoadingRepos(true);
    try {
      const res = await fetch(`${API_BASE}/api/repos`);
      const data = await res.json();
      const list = Array.isArray(data.repos) ? data.repos : [];
      setRepos(list);
      if (selectFirstIfEmpty && list.length > 0) {
        setActiveScan((curr) => curr || null);
        const firstId = list[0]._id;
        const fullRes = await fetch(`${API_BASE}/api/repos/${firstId}`);
        if (fullRes.ok) {
          const full = await fullRes.json();
          setActiveScan(full);
        }
      }
    } catch (err) {
      setErrorMsg(`Cannot reach backend API at ${API_BASE}. Make sure Node backend is running.`);
    } finally {
      setLoadingRepos(false);
    }
  }, []);

  useEffect(() => {
    fetchHealth();
    fetchRepos(true);
    const interval = window.setInterval(fetchHealth, 15000);
    return () => window.clearInterval(interval);
  }, [fetchHealth, fetchRepos]);

  async function selectRepo(id) {
    setErrorMsg("");
    try {
      const res = await fetch(`${API_BASE}/api/repos/${id}`);
      if (!res.ok) throw new Error("Failed to load scan details.");
      const data = await res.json();
      setActiveScan(data);
      setScanNotice(null);
    } catch (err) {
      setErrorMsg(err.message);
    }
  }

  async function handleDeleteRepo(e, id, repoName) {
    e.stopPropagation();
    try {
      const res = await fetch(`${API_BASE}/api/repos/${id}`, { method: "DELETE" });
      if (!res.ok) throw new Error("Failed to delete repository scan.");
      setRepos((prev) => prev.filter((r) => r._id !== id));
      if (activeScan?._id === id) {
        setActiveScan(null);
        setScanNotice(null);
      }
      showToast(`Deleted "${repoName}" from MongoDB.`, "info");
    } catch (err) {
      setErrorMsg(err.message);
    }
  }

  async function runScan(payload) {
    setScanning(true);
    setErrorMsg("");
    setScanNotice(null);
    try {
      const res = await fetch(`${API_BASE}/api/repos/scan`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Scan failed.");
      }
      setActiveScan(data.scan);
      setScanNotice({
        message: data.message,
        skipped_files: data.skipped_files || [],
      });
      showToast(data.message, "success");
      await fetchRepos(false);
    } catch (err) {
      setErrorMsg(err.message);
      showToast(err.message, "error");
    } finally {
      setScanning(false);
    }
  }

  async function handleGitHubScan(e) {
    e.preventDefault();
    if (!githubUrl.trim()) {
      setErrorMsg("Please enter a public GitHub repository URL (e.g., https://github.com/owner/repo).");
      return;
    }
    await runScan({
      github_url: githubUrl.trim(),
      enable_llm: false,
      force_rescan: forceRescan,
    });
  }

  async function handleLoadSampleAndScan() {
    setDemoRepoId(SAMPLE_DEMO_REPO_ID);
    setDemoPyCode(SAMPLE_DEMO_PY_CODE);
    setDemoMdCode(SAMPLE_DEMO_MD_CODE);
    await runScan({
      repo_id: SAMPLE_DEMO_REPO_ID,
      files: [
        { path: SAMPLE_DEMO_PY_PATH, content: SAMPLE_DEMO_PY_CODE },
        { path: SAMPLE_DEMO_MD_PATH, content: SAMPLE_DEMO_MD_CODE },
      ],
      enable_llm: false,
      force_rescan: forceRescan,
    });
  }

  async function handleCustomSandboxRescan() {
    const id = demoRepoId.trim() || SAMPLE_DEMO_REPO_ID;
    await runScan({
      repo_id: id,
      files: [
        { path: SAMPLE_DEMO_PY_PATH, content: demoPyCode },
        { path: SAMPLE_DEMO_MD_PATH, content: demoMdCode },
      ],
      enable_llm: false,
      force_rescan: forceRescan,
    });
  }

  async function handleUpdateDrift(reportId, status, editedDiff) {
    if (!activeScan?._id) return;
    setUpdatingDriftId(reportId);
    setErrorMsg("");
    try {
      const body = { status };
      if (typeof editedDiff === "string") {
        body.edited_diff = editedDiff;
      }
      const res = await fetch(`${API_BASE}/api/repos/${activeScan._id}/drifts/${reportId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to update drift item.");
      setActiveScan((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          summary: data.summary || prev.summary,
          drift_reports: prev.drift_reports.map((d) => (d.report_id === reportId ? data.drift : d)),
        };
      });
      showToast(`Drift ${reportId} marked as "${status}".`, "success");
    } catch (err) {
      setErrorMsg(err.message);
    } finally {
      setUpdatingDriftId(null);
    }
  }

  const summary = activeScan?.summary || {};
  const healthScore = typeof summary.health_score === "number" ? summary.health_score : 0;

  return (
    <div className="app-shell">
      {/* Left Sidebar — Repository History */}
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-icon">
            <Compass size={22} />
          </div>
          <div>
            <h2 className="brand-title">CodeCompass</h2>
            <p className="brand-subtitle">Traceability & Drift Engine</p>
          </div>
        </div>

        <div className="sidebar-section-header">
          <span>Scanned Repositories ({repos.length})</span>
          <button
            className="icon-btn"
            onClick={() => fetchRepos(false)}
            title="Refresh repository history"
          >
            <RefreshCw size={13} className={loadingRepos ? "spin" : ""} />
          </button>
        </div>

        <div className="repo-list">
          {repos.length === 0 ? (
            <div className="sidebar-empty">
              No saved scans yet.
              <br />
              Click <strong>Load Sample Demo & Scan</strong> or enter a GitHub URL to begin.
            </div>
          ) : (
            repos.map((r) => {
              const score = typeof r.summary?.health_score === "number" ? r.summary.health_score : 0;
              const drifts = r.summary?.total_drifts ?? 0;
              const isSelected = activeScan?._id === r._id;

              return (
                <div
                  key={r._id}
                  className={`repo-item ${isSelected ? "active" : ""}`}
                  onClick={() => selectRepo(r._id)}
                >
                  <div className="repo-item-top">
                    <span className="repo-name" title={r.repo_id}>
                      {r.repo_id}
                    </span>
                    <button
                      className="icon-btn danger"
                      title="Delete scan"
                      onClick={(e) => handleDeleteRepo(e, r._id, r.repo_id)}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                  <div className="repo-meta">
                    <span className={`health-pill ${getHealthClass(score)}`}>{score}% health</span>
                    <span>
                      {drifts} drift{drifts === 1 ? "" : "s"}
                    </span>
                  </div>
                </div>
              );
            })
          )}
        </div>

        <div className="sidebar-footer">
          <strong>CodeCompass — Local Hybrid MVP</strong>
          AST + Deterministic & Semantic Drift · Zero Paid APIs
          <div style={{ marginTop: 6, opacity: 0.85 }}>
            OIST Bhopal · 5th Sem Minor Project
            <br />
            Ifrah · Junaid · Kshitij · Mohd. Bilal
          </div>
        </div>
      </aside>

      {/* Main Content Area */}
      <main className="main-area">
        {/* Top Bar */}
        <header className="topbar">
          <div className="topbar-title">
            <h1>
              {activeScan ? (
                <span style={{ display: "inline-flex", alignItems: "center", gap: 9 }}>
                  <GitBranch size={20} color="#818cf8" />
                  {activeScan.repo_id}
                </span>
              ) : (
                "Automated Bidirectional Code-to-Doc Traceability"
              )}
            </h1>
            <p>
              {activeScan?.github_url
                ? activeScan.github_url
                : "Static Python AST analysis, Markdown claim extraction, bidirectional linking & evidence-backed drift review."}
            </p>
          </div>

          <div className="status-group">
            <span className="status-chip">
              <span className={`status-dot ${health?.status === "ok" ? "" : "offline"}`} />
              Backend: {health?.status === "ok" ? "Online" : "Offline"}
            </span>
            <span className="status-chip">
              <span className={`status-dot ${health?.mongodb?.connected ? "" : "offline"}`} />
              MongoDB: {health?.mongodb?.connected ? "Connected" : health?.mongodb?.state || "Checking"}
            </span>
            <span className="status-chip" style={{ color: "#22d3ee" }}>
              <Cpu size={12} /> Local AST + Semantic
            </span>
          </div>
        </header>

        {/* Top Scan Workspace */}
        <section className="panel">
          <div className="mode-tabs">
            <div className="mode-tab-group">
              <button
                className={`mode-tab ${scanMode === "demo" ? "active" : ""}`}
                onClick={() => setScanMode("demo")}
              >
                <FlaskConical size={15} /> Interactive Demo Sandbox
              </button>
              <button
                className={`mode-tab ${scanMode === "github" ? "active" : ""}`}
                onClick={() => setScanMode("github")}
              >
                <Github size={15} /> GitHub URL Scan
              </button>
            </div>

            <label className="checkbox-label">
              <input
                type="checkbox"
                checked={forceRescan}
                onChange={(e) => setForceRescan(e.target.checked)}
              />
              Force Rescan (bypass SHA-256 cache)
            </label>
          </div>

          {scanMode === "github" ? (
            <form className="scan-row" onSubmit={handleGitHubScan}>
              <input
                type="url"
                className="text-input"
                placeholder="https://github.com/owner/repository (public repo with .py & .md files)"
                value={githubUrl}
                onChange={(e) => setGithubUrl(e.target.value)}
              />
              <button type="submit" className="btn btn-primary" disabled={scanning}>
                {scanning ? <Loader2 size={15} className="spin" /> : <Play size={15} />}
                {scanning ? "Scanning Repo..." : "Scan Repo"}
              </button>
            </form>
          ) : (
            <div>
              <div className="sandbox-actions">
                <button
                  className="btn btn-emerald"
                  onClick={handleLoadSampleAndScan}
                  disabled={scanning}
                >
                  {scanning ? <Loader2 size={15} className="spin" /> : <Play size={15} />}
                  {scanning ? "Analyzing..." : "Load Sample Demo & Scan"}
                </button>
                <button
                  className="btn btn-ghost"
                  onClick={() => setDrawerOpen((v) => !v)}
                >
                  {drawerOpen ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
                  Edit Demo Code / Docs
                </button>
                <span style={{ fontSize: "0.78rem", color: "#94a3b8" }}>
                  Pre-loaded with <span className="mono">auth_service.py</span> + outdated{" "}
                  <span className="mono">README.md</span> (structural + semantic drifts).
                </span>
              </div>

              {drawerOpen && (
                <div className="sandbox-drawer">
                  <div className="scan-row">
                    <span style={{ fontSize: "0.79rem", color: "#94a3b8", fontWeight: 600 }}>
                      Sandbox Repo ID:
                    </span>
                    <input
                      type="text"
                      className="text-input"
                      style={{ maxWidth: 280, padding: "7px 12px", fontSize: "0.82rem" }}
                      value={demoRepoId}
                      onChange={(e) => setDemoRepoId(e.target.value)}
                    />
                    <button
                      className="btn btn-primary btn-sm"
                      onClick={handleCustomSandboxRescan}
                      disabled={scanning}
                    >
                      {scanning ? <Loader2 size={14} className="spin" /> : <RefreshCw size={14} />}
                      Re-Scan Edited Files
                    </button>
                  </div>

                  <div className="editor-grid">
                    <div className="editor-pane">
                      <div className="editor-pane-header">
                        <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                          <Code2 size={14} color="#22d3ee" /> {SAMPLE_DEMO_PY_PATH}
                        </span>
                        <span style={{ fontSize: "0.7rem", color: "#64748b" }}>Python Source</span>
                      </div>
                      <textarea
                        className="code-textarea"
                        value={demoPyCode}
                        onChange={(e) => setDemoPyCode(e.target.value)}
                        spellCheck={false}
                      />
                    </div>

                    <div className="editor-pane">
                      <div className="editor-pane-header">
                        <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                          <FileText size={14} color="#fbbf24" /> {SAMPLE_DEMO_MD_PATH}
                        </span>
                        <span style={{ fontSize: "0.7rem", color: "#64748b" }}>Markdown Docs</span>
                      </div>
                      <textarea
                        className="code-textarea"
                        value={demoMdCode}
                        onChange={(e) => setDemoMdCode(e.target.value)}
                        spellCheck={false}
                      />
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {errorMsg && (
            <div className="banner banner-error">
              <AlertCircle size={16} style={{ flexShrink: 0, marginTop: 1 }} />
              <span>{errorMsg}</span>
            </div>
          )}

          {scanNotice && (
            <div className={`banner ${scanNotice.skipped_files.length > 0 ? "banner-info" : "banner-success"}`}>
              <CheckCircle2 size={16} style={{ flexShrink: 0, marginTop: 1 }} />
              <div>
                <div>{scanNotice.message}</div>
                {scanNotice.skipped_files.length > 0 && (
                  <div style={{ marginTop: 4, fontSize: "0.76rem", opacity: 0.9 }}>
                    Skipped unchanged file(s):{" "}
                    <span className="mono">{scanNotice.skipped_files.join(", ")}</span>
                  </div>
                )}
              </div>
            </div>
          )}
        </section>

        {/* Active Scan View */}
        {!activeScan ? (
          <section className="panel empty-state">
            <Compass size={46} color="#6366f1" />
            <h3>Ready to detect documentation drift</h3>
            <p>
              Launch a 1-click scan of the built-in <strong>Auth Service Demo</strong> or paste any
              public GitHub repository URL above. All AST parsing, bidirectional traceability,
              semantic drift detection, and diff generation run 100% locally.
            </p>
            <button className="btn btn-emerald" onClick={handleLoadSampleAndScan} disabled={scanning}>
              <Play size={15} /> Load Sample Demo & Scan
            </button>
          </section>
        ) : (
          <>
            {/* Summary KPI Cards */}
            <section className="kpi-grid">
              <div className="kpi-card">
                <div className="kpi-label">
                  Health Score <Activity size={14} color={getHealthColor(healthScore)} />
                </div>
                <div className="kpi-value" style={{ color: getHealthColor(healthScore) }}>
                  {healthScore}%
                </div>
                <div className="progress-bar">
                  <div
                    className="progress-fill"
                    style={{
                      width: `${healthScore}%`,
                      background: getHealthColor(healthScore),
                    }}
                  />
                </div>
              </div>

              <div className="kpi-card">
                <div className="kpi-label">
                  Code Units <Code2 size={14} color="#22d3ee" />
                </div>
                <div className="kpi-value">{summary.total_code_units ?? 0}</div>
                <div className="kpi-sub">Python AST extracted</div>
              </div>

              <div className="kpi-card">
                <div className="kpi-label">
                  Doc Claims <FileText size={14} color="#fbbf24" />
                </div>
                <div className="kpi-value">{summary.total_doc_claims ?? 0}</div>
                <div className="kpi-sub">Markdown sections parsed</div>
              </div>

              <div className="kpi-card">
                <div className="kpi-label">
                  Trace Links <Link2 size={14} color="#818cf8" />
                </div>
                <div className="kpi-value">{summary.total_trace_links ?? 0}</div>
                <div className="kpi-sub">
                  {summary.synced_links ?? 0} synced · {summary.drifted_links ?? 0} drifted
                </div>
              </div>

              <div className="kpi-card">
                <div className="kpi-label">
                  Structural Drifts <ShieldAlert size={14} color="#f59e0b" />
                </div>
                <div className="kpi-value" style={{ color: "#fbbf24" }}>
                  {summary.structural_drifts ?? 0}
                </div>
                <div className="kpi-sub">Module 4A · Deterministic</div>
              </div>

              <div className="kpi-card">
                <div className="kpi-label">
                  Semantic Drifts <Sparkles size={14} color="#f43f5e" />
                </div>
                <div className="kpi-value" style={{ color: "#fb7185" }}>
                  {summary.semantic_drifts ?? 0}
                </div>
                <div className="kpi-sub">Module 4B · Behavior/Defaults</div>
              </div>
            </section>

            {/* Tabbed Main Workspace */}
            <section className="panel">
              <div className="view-tabs">
                <button
                  className={`view-tab ${activeTab === "drifts" ? "active" : ""}`}
                  onClick={() => setActiveTab("drifts")}
                >
                  <ShieldAlert size={15} /> Drift Review Queue
                  <span className="count-badge">{activeScan.drift_reports?.length ?? 0}</span>
                </button>
                <button
                  className={`view-tab ${activeTab === "trace" ? "active" : ""}`}
                  onClick={() => setActiveTab("trace")}
                >
                  <Link2 size={15} /> Bidirectional Traceability Matrix
                  <span className="count-badge">{activeScan.trace_links?.length ?? 0}</span>
                </button>
                <button
                  className={`view-tab ${activeTab === "units" ? "active" : ""}`}
                  onClick={() => setActiveTab("units")}
                >
                  <Layers size={15} /> Code Units & Incremental Sync
                  <span className="count-badge">{summary.total_files ?? 0}</span>
                </button>
              </div>

              <div style={{ marginTop: 16 }}>
                {activeTab === "drifts" && (
                  <DriftQueueTab
                    scan={activeScan}
                    onUpdateDrift={handleUpdateDrift}
                    updatingId={updatingDriftId}
                  />
                )}
                {activeTab === "trace" && <TraceabilityTab scan={activeScan} />}
                {activeTab === "units" && <CodeUnitsTab scan={activeScan} />}
              </div>
            </section>
          </>
        )}
      </main>

      {toast && (
        <div className="toast">
          {toast.kind === "error" ? (
            <AlertCircle size={15} color="#f43f5e" />
          ) : (
            <CheckCircle2 size={15} color="#10b981" />
          )}
          <span>{toast.text}</span>
        </div>
      )}
    </div>
  );
}
