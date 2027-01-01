const mongoose = require("mongoose");

const DriftReportSchema = new mongoose.Schema({
  report_id: String,
  link_id: String,
  unit_id: String,
  source_file: String,
  drift_type: { type: String, enum: ["structural", "semantic"] },
  verdict: String,
  confidence: Number,
  cited_lines: [Number],
  reason: String,
  suggested_diff: String,
  status: {
    type: String,
    enum: ["pending", "accepted", "edited", "rejected"],
    default: "pending",
  },
  edited_diff: { type: String, default: "" },
});

const ScanResultSchema = new mongoose.Schema(
  {
    repo_id: { type: String, required: true, unique: true },
    github_url: { type: String, default: "" },
    file_hashes: { type: Map, of: String, default: {} },
    summary: { type: Object, default: {} },
    code_units: { type: Array, default: [] },
    doc_claims: { type: Array, default: [] },
    trace_links: { type: Array, default: [] },
    drift_reports: { type: [DriftReportSchema], default: [] },
  },
  { timestamps: true }
);

module.exports = mongoose.model("ScanResult", ScanResultSchema);