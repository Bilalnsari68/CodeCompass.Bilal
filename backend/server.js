require("dotenv").config();
const express = require("express");
const mongoose = require("mongoose");
const cors = require("cors");
const axios = require("axios");
const ScanResult = require("./models/ScanResult");

const app = express();
const PORT = process.env.PORT || 5000;
const MONGO_URI = process.env.MONGO_URI;
const PYTHON_ENGINE_URL = (process.env.PYTHON_ENGINE_URL || "http://127.0.0.1:8000").replace(/\/$/, "");

app.use(cors());
app.use(express.json({ limit: "10mb" }));

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const IGNORED_DIRS = ["node_modules", "venv", ".venv", "__pycache__", ".git", "dist", "build", ".mypy_cache", ".pytest_cache"];
const MAX_GITHUB_FILES = 25;

function parseGitHubUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== "string") return null;
  const cleaned = rawUrl.trim().replace(/\.git$/i, "").replace(/\/+$/, "");
  const match = cleaned.match(/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)/i);
  if (!match) return null;
  return { owner: match[1], repo: match[2], url: `https://github.com/${match[1]}/${match[2]}` };
}

function shouldIgnorePath(filePath) {
  const segments = filePath.split("/");
  return segments.some((seg) => IGNORED_DIRS.includes(seg));
}

async function fetchRepoFilesFromGitHub(githubUrl, preferredBranch = null) {
  const parsed = parseGitHubUrl(githubUrl);
  if (!parsed) {
    throw new Error("Invalid GitHub repository URL. Expected format: https://github.com/owner/repo");
  }

  const headers = {
    Accept: "application/vnd.github+json",
    "User-Agent": "CodeCompass-MVP/1.0",
  };
  if (process.env.GITHUB_TOKEN) {
    headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  }

  let branch = preferredBranch;
  if (!branch) {
    const repoResp = await axios.get(`https://api.github.com/repos/${parsed.owner}/${parsed.repo}`, {
      headers,
      timeout: 15000,
    });
    branch = repoResp.data.default_branch || "main";
  }

  const treeResp = await axios.get(
    `https://api.github.com/repos/${parsed.owner}/${parsed.repo}/git/trees/${encodeURIComponent(branch)}?recursive=1`,
    { headers, timeout: 20000 }
  );

  const tree = Array.isArray(treeResp.data.tree) ? treeResp.data.tree : [];
  const candidateBlobs = tree.filter((item) => {
    if (item.type !== "blob" || !item.path) return false;
    if (shouldIgnorePath(item.path)) return false;
    const lower = item.path.toLowerCase();
    return lower.endsWith(".py") || lower.endsWith(".md");
  });

  // Prioritize README.md + shallow .py/.md files so representative files fit in the 25-file cap
  candidateBlobs.sort((a, b) => {
    const aReadme = a.path.toLowerCase() === "readme.md" ? -2 : a.path.toLowerCase().endsWith("readme.md") ? -1 : 0;
    const bReadme = b.path.toLowerCase() === "readme.md" ? -2 : b.path.toLowerCase().endsWith("readme.md") ? -1 : 0;
    if (aReadme !== bReadme) return aReadme - bReadme;
    const aDepth = a.path.split("/").length;
    const bDepth = b.path.split("/").length;
    if (aDepth !== bDepth) return aDepth - bDepth;
    return a.path.localeCompare(b.path);
  });

  const selected = candidateBlobs.slice(0, MAX_GITHUB_FILES);
  if (selected.length === 0) {
    throw new Error("No Python (.py) or Markdown (.md) files found in the repository.");
  }

  const fetched = await Promise.all(
    selected.map(async (item) => {
      const encodedPath = item.path
        .split("/")
        .map((segment) => encodeURIComponent(segment))
        .join("/");
      const rawUrl = `https://raw.githubusercontent.com/${parsed.owner}/${parsed.repo}/${encodeURIComponent(branch)}/${encodedPath}`;
      try {
        const resp = await axios.get(rawUrl, {
          responseType: "text",
          timeout: 15000,
          transformResponse: [(data) => data],
        });
        return {
          path: item.path,
          content: typeof resp.data === "string" ? resp.data : String(resp.data ?? ""),
        };
      } catch (err) {
        console.warn(`Skipping ${item.path}: ${err.message}`);
        return null;
      }
    })
  );

  const files = fetched.filter(Boolean);
  if (files.length === 0) {
    throw new Error("Failed to download repository files from GitHub.");
  }

  return { parsed, branch, files };
}

function encodeHashKey(key) {
  return String(key).replace(/\./g, "__DOT__").replace(/\$/g, "__USD__");
}

function decodeHashKey(key) {
  return String(key).replace(/__DOT__/g, ".").replace(/__USD__/g, "$");
}

function encodeHashesForMongo(obj = {}) {
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    out[encodeHashKey(k)] = v;
  }
  return out;
}

function mapToPlainObject(val) {
  if (!val) return {};
  const raw = val instanceof Map ? Object.fromEntries(val.entries()) : typeof val === "object" ? { ...val } : {};
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    out[decodeHashKey(k)] = v;
  }
  return out;
}

function sanitizeScanForResponse(doc) {
  if (!doc) return doc;
  const obj = typeof doc.toObject === "function" ? doc.toObject() : { ...doc };
  obj.file_hashes = mapToPlainObject(obj.file_hashes);
  return obj;
}

function computeDriftStatusCounts(driftReports = []) {
  const counts = { pending: 0, accepted: 0, edited: 0, rejected: 0 };
  for (const d of driftReports) {
    if (d && counts[d.status] !== undefined) counts[d.status] += 1;
  }
  return counts;
}

async function runScanPipeline({ repo_id, github_url = "", files = null, enable_llm = false, force_rescan = false, branch = null }) {
  let resolvedRepoId = (repo_id || "").trim();
  let resolvedGithubUrl = (github_url || "").trim();
  let resolvedFiles = Array.isArray(files) ? files : null;

  if ((!resolvedFiles || resolvedFiles.length === 0) && resolvedGithubUrl) {
    const gh = await fetchRepoFilesFromGitHub(resolvedGithubUrl, branch);
    resolvedFiles = gh.files;
    resolvedGithubUrl = gh.parsed.url;
    if (!resolvedRepoId) {
      resolvedRepoId = `${gh.parsed.owner}/${gh.parsed.repo}`;
    }
  }

  if (!resolvedRepoId) {
    const err = new Error("Either repo_id or a valid github_url is required.");
    err.statusCode = 400;
    throw err;
  }
  if (!resolvedFiles || resolvedFiles.length === 0) {
    const err = new Error("Provide either a public github_url or a non-empty files array.");
    err.statusCode = 400;
    throw err;
  }

  const normalizedFiles = resolvedFiles
    .filter((f) => f && typeof f.path === "string" && typeof f.content === "string")
    .map((f) => ({ path: f.path.trim(), content: f.content }));

  if (normalizedFiles.length === 0) {
    const err = new Error("No valid { path, content } file objects found.");
    err.statusCode = 400;
    throw err;
  }

  const existing = await ScanResult.findOne({ repo_id: resolvedRepoId });
  const previousHashes = !force_rescan && existing ? mapToPlainObject(existing.file_hashes) : {};

  let engineResp;
  try {
    engineResp = await axios.post(
      `${PYTHON_ENGINE_URL}/analyze`,
      {
        repo_id: resolvedRepoId,
        files: normalizedFiles,
        previous_hashes: previousHashes,
        enable_llm: Boolean(enable_llm),
      },
      { timeout: 60000 }
    );
  } catch (err) {
    const detail = err.response?.data?.detail || err.message;
    const e = new Error(`Python analysis engine error (${PYTHON_ENGINE_URL}): ${detail}`);
    e.statusCode = 502;
    throw e;
  }

  const data = engineResp.data;
  const skippedFiles = Array.isArray(data.skipped_files) ? data.skipped_files : [];
  const updatedHashes = data.updated_hashes || {};

  // If all files are unchanged and we already have a stored scan, preserve the full report
  // while updating summary sync metadata so the UI shows incremental cache hits without losing data.
  if (data.all_unchanged && existing) {
    const mergedSummary = {
      ...(existing.summary || {}),
      total_files: normalizedFiles.length,
      analyzed_files: 0,
      skipped_files_count: skippedFiles.length,
      skipped_files: skippedFiles,
      all_unchanged: true,
      files: data.file_statuses || existing.summary?.files || [],
      last_checked_at: new Date().toISOString(),
    };

    const updated = await ScanResult.findByIdAndUpdate(
      existing._id,
      {
        $set: {
          github_url: resolvedGithubUrl || existing.github_url || "",
          file_hashes: encodeHashesForMongo(updatedHashes),
          summary: mergedSummary,
        },
      },
      { returnDocument: "after" }
    );

    return {
      message: `All ${skippedFiles.length} file(s) unchanged — served from SHA-256 incremental cache.`,
      skipped_files: skippedFiles,
      scan: sanitizeScanForResponse(updated),
    };
  }

  // Build updated summary including drift counts
  const driftReports = Array.isArray(data.drift_reports) ? data.drift_reports : [];
  const enrichedSummary = {
    ...(data.summary || {}),
    skipped_files: skippedFiles,
    skipped_files_count: skippedFiles.length,
    status_counts: computeDriftStatusCounts(driftReports),
    last_checked_at: new Date().toISOString(),
  };

  const scan = await ScanResult.findOneAndUpdate(
    { repo_id: resolvedRepoId },
    {
      $set: {
        repo_id: resolvedRepoId,
        github_url: resolvedGithubUrl || existing?.github_url || "",
        file_hashes: encodeHashesForMongo(updatedHashes),
        summary: enrichedSummary,
        code_units: Array.isArray(data.code_units) ? data.code_units : [],
        doc_claims: Array.isArray(data.doc_claims) ? data.doc_claims : [],
        trace_links: Array.isArray(data.trace_links) ? data.trace_links : [],
        drift_reports: driftReports,
      },
    },
    { upsert: true, returnDocument: "after", setDefaultsOnInsert: true }
  );

  const msg =
    skippedFiles.length > 0
      ? `Scan complete. Analyzed ${enrichedSummary.analyzed_files ?? normalizedFiles.length - skippedFiles.length} changed file(s), skipped ${skippedFiles.length} unchanged file(s).`
      : `Scan complete. Analyzed ${normalizedFiles.length} file(s) and detected ${driftReports.length} drift item(s).`;

  return {
    message: msg,
    skipped_files: skippedFiles,
    scan: sanitizeScanForResponse(scan),
  };
}

// ---------------------------------------------------------------------------
// API Endpoints
// ---------------------------------------------------------------------------

// 1. Health Check
app.get("/api/health", (req, res) => {
  const readyState = mongoose.connection.readyState;
  const states = { 0: "disconnected", 1: "connected", 2: "connecting", 3: "disconnecting" };
  res.json({
    status: "ok",
    service: "codecompass-backend",
    mongodb: {
      state: states[readyState] || "unknown",
      readyState,
      connected: readyState === 1,
    },
    python_engine_url: PYTHON_ENGINE_URL,
  });
});

// 2. Scan Repository (GitHub URL or direct files payload)
app.post("/api/repos/scan", async (req, res) => {
  try {
    const { repo_id, github_url, files, enable_llm, force_rescan } = req.body || {};
    const result = await runScanPipeline({ repo_id, github_url, files, enable_llm, force_rescan });
    res.json(result);
  } catch (err) {
    const status = err.statusCode || (err.response?.status === 404 ? 404 : err.response?.status === 403 ? 403 : 500);
    const ghMsg = err.response?.data?.message;
    const message = ghMsg ? `GitHub API error: ${ghMsg}` : err.message || "Scan failed.";
    console.error("[POST /api/repos/scan]", message);
    res.status(status).json({ error: message });
  }
});

// 3. List all saved scans
app.get("/api/repos", async (req, res) => {
  try {
    const repos = await ScanResult.find({}, "repo_id github_url summary updatedAt createdAt")
      .sort({ updatedAt: -1 })
      .lean();
    res.json({ repos });
  } catch (err) {
    console.error("[GET /api/repos]", err.message);
    res.status(500).json({ error: err.message });
  }
});

// 4. Get full scan result by MongoDB _id
app.get("/api/repos/:id", async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ error: "Invalid scan ID format." });
    }
    const scan = await ScanResult.findById(id).lean();
    if (!scan) {
      return res.status(404).json({ error: "Scan result not found." });
    }
    res.json(sanitizeScanForResponse(scan));
  } catch (err) {
    console.error("[GET /api/repos/:id]", err.message);
    res.status(500).json({ error: err.message });
  }
});

// 5. Delete saved scan by MongoDB _id
app.delete("/api/repos/:id", async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ error: "Invalid scan ID format." });
    }
    const deleted = await ScanResult.findByIdAndDelete(id);
    if (!deleted) {
      return res.status(404).json({ error: "Scan result not found." });
    }
    res.json({ message: `Deleted scan for ${deleted.repo_id}`, id });
  } catch (err) {
    console.error("[DELETE /api/repos/:id]", err.message);
    res.status(500).json({ error: err.message });
  }
});

// 6. Update drift review status / edited_diff
app.patch("/api/repos/:id/drifts/:reportId", async (req, res) => {
  try {
    const { id, reportId } = req.params;
    const { status, edited_diff } = req.body || {};

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ error: "Invalid scan ID format." });
    }

    const allowedStatuses = ["pending", "accepted", "edited", "rejected"];
    if (!status || !allowedStatuses.includes(status)) {
      return res.status(400).json({ error: `Invalid status. Must be one of: ${allowedStatuses.join(", ")}` });
    }

    const scan = await ScanResult.findById(id);
    if (!scan) {
      return res.status(404).json({ error: "Scan result not found." });
    }

    const drift = scan.drift_reports.find((d) => d.report_id === reportId);
    if (!drift) {
      return res.status(404).json({ error: `Drift report '${reportId}' not found.` });
    }

    drift.status = status;
    if (typeof edited_diff === "string") {
      drift.edited_diff = edited_diff;
    }

    scan.summary = {
      ...(scan.summary || {}),
      status_counts: computeDriftStatusCounts(scan.drift_reports),
    };
    scan.markModified("drift_reports");
    scan.markModified("summary");
    await scan.save();

    res.json({
      message: `Drift '${reportId}' updated to '${status}'.`,
      drift,
      summary: scan.summary,
    });
  } catch (err) {
    console.error("[PATCH /api/repos/:id/drifts/:reportId]", err.message);
    res.status(500).json({ error: err.message });
  }
});

// 7. GitHub Push Webhook Handler
app.post("/api/webhooks/github", async (req, res) => {
  try {
    const event = req.headers["x-github-event"] || "push";
    if (event === "ping") {
      return res.json({ message: "Webhook ping acknowledged." });
    }
    if (event !== "push") {
      return res.json({ message: `Ignored GitHub event '${event}'. Only 'push' triggers incremental re-scan.` });
    }

    const payload = req.body || {};
    const repoUrl = payload.repository?.html_url;
    const repoFullName = payload.repository?.full_name;
    const ref = payload.ref || "";
    const branch = ref.startsWith("refs/heads/") ? ref.replace("refs/heads/", "") : null;

    if (!repoUrl || !repoFullName) {
      return res.status(400).json({ error: "Missing repository.html_url or repository.full_name in webhook payload." });
    }

    // Collect changed file paths from commits for transparency
    const changed = new Set();
    if (Array.isArray(payload.commits)) {
      for (const c of payload.commits) {
        for (const f of [...(c.added || []), ...(c.modified || []), ...(c.removed || [])]) {
          changed.add(f);
        }
      }
    }

    const result = await runScanPipeline({
      repo_id: repoFullName,
      github_url: repoUrl,
      branch,
      force_rescan: false,
      enable_llm: false,
    });

    res.json({
      message: `Webhook incremental re-scan completed for ${repoFullName}.`,
      commit_changed_files: Array.from(changed),
      skipped_files: result.skipped_files,
      summary: result.scan.summary,
      scan_id: result.scan._id,
    });
  } catch (err) {
    console.error("[POST /api/webhooks/github]", err.message);
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

// ---------------------------------------------------------------------------
// Start Server + Connect MongoDB
// ---------------------------------------------------------------------------

async function start() {
  if (!MONGO_URI) {
    console.error("ERROR: MONGO_URI is missing in backend/.env");
    process.exit(1);
  }

  try {
    await mongoose.connect(MONGO_URI);
    console.log("MongoDB connected successfully.");
  } catch (err) {
    console.error("MongoDB connection error:", err.message);
    process.exit(1);
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`CodeCompass backend running on http://127.0.0.1:${PORT}`);
    console.log(`Connected Python analysis engine: ${PYTHON_ENGINE_URL}`);
  });
}

start();
