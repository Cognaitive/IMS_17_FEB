const MismatchReport = require("../models/MismatchReport");

// @desc    List mismatch reports (admin/owner inbox)
// @route   GET /api/mismatch-reports
// @access  Private (owner + admin)
const listMismatchReports = async (req, res) => {
  try {
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 25));
    const status = String(req.query.status || "").trim().toLowerCase();

    const filter = {};
    if (status && ["pending", "proposed", "applied", "failed"].includes(status)) {
      filter.status = status;
    }

    const [rows, total] = await Promise.all([
      MismatchReport.find(filter)
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      MismatchReport.countDocuments(filter),
    ]);

    res.json({
      success: true,
      data: rows,
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit) || 0,
    });
  } catch (error) {
    console.error("List mismatch reports failed:", error);
    res.status(500).json({
      success: false,
      message: error.message || "Failed to list mismatch reports",
    });
  }
};

// @desc    Get one mismatch report
// @route   GET /api/mismatch-reports/:id
// @access  Private (owner + admin)
const getMismatchReport = async (req, res) => {
  try {
    const report = await MismatchReport.findById(req.params.id).lean();
    if (!report) {
      return res.status(404).json({ success: false, message: "Report not found" });
    }
    res.json({ success: true, data: report });
  } catch (error) {
    console.error("Get mismatch report failed:", error);
    res.status(500).json({
      success: false,
      message: error.message || "Failed to get mismatch report",
    });
  }
};

/**
 * Confirm-apply a proposed/pending published report by reusing the
 * product mismatch-report endpoint (confirm:true).
 * Mutates req.params/body then delegates so scrape+apply stay single-sourced.
 */
const applyMismatchReport = async (req, res) => {
  try {
    const report = await MismatchReport.findById(req.params.id);
    if (!report) {
      return res.status(404).json({ success: false, message: "Report not found" });
    }
    if (!["pending", "proposed"].includes(report.status)) {
      return res.status(400).json({
        success: false,
        message: `Report is already ${report.status}`,
      });
    }
    if (report.kind === "usn_sale") {
      return res.status(400).json({
        success: false,
        message:
          "USN sale mismatches stay pending for approval and are not applied as listing fixes",
      });
    }
    if (!report.productId) {
      return res.status(400).json({
        success: false,
        message: "Report has no product id",
      });
    }

    req.params = { ...req.params, id: String(report.productId) };
    req.body = {
      url: report.competitorUrl,
      note: report.note || "",
      confirm: true,
      reportId: String(report._id),
    };

    // Lazy require avoids circular load with enrichmentController.
    const { reportProductMismatch } = require("./enrichmentController");
    return reportProductMismatch(req, res);
  } catch (error) {
    console.error("Apply mismatch report failed:", error);
    res.status(500).json({
      success: false,
      message: error.message || "Failed to apply mismatch report",
    });
  }
};

const escapeRegex = (value) =>
  String(value || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Queue staff USN sale attempts that could not be marked sold.
 * Reuses MismatchReport (kind: usn_sale, status: pending). Dedupes open rows
 * for the same SKU + USN so a retry does not stack the queue.
 */
const enqueueUsnSaleMismatches = async ({ items, staff, note, soldAt }) => {
  const list = Array.isArray(items) ? items : [];
  if (!list.length) return [];

  const reporterId = staff?.id || staff?._id;
  if (!reporterId) {
    const err = new Error("Staff user is required to queue a mismatch");
    err.statusCode = 400;
    throw err;
  }

  const noteText = String(note || "").trim().slice(0, 2000);
  const when =
    soldAt instanceof Date && !Number.isNaN(soldAt.getTime()) ? soldAt : null;
  const queued = [];

  for (const item of list) {
    const sku = String(item?.sku || "").trim();
    const usn = String(item?.usn || "").trim();
    if (!usn) continue;
    const reason = String(item?.reason || "USN not available").trim();

    const existing = await MismatchReport.findOne({
      kind: "usn_sale",
      status: "pending",
      sku: new RegExp(`^${escapeRegex(sku)}$`, "i"),
      usn: new RegExp(`^${escapeRegex(usn)}$`, "i"),
    })
      .select("_id")
      .lean();

    if (existing) {
      queued.push({
        sku,
        usn,
        reason,
        status: "pending",
        reportId: existing._id,
        alreadyQueued: true,
        productId: item.productId || null,
      });
      continue;
    }

    const payload = {
      kind: "usn_sale",
      sku,
      brand: item.brand || "",
      title: item.title || "",
      usn,
      reason,
      note: noteText,
      requestedSoldAt: when,
      reporterId,
      reporterName: staff?.name || "",
      reporterEmail: staff?.email || "",
      status: "pending",
      proposal: {
        kind: "usn_sale",
        sku,
        usn,
        reason,
        soldAt: when,
      },
    };
    if (item.productId) payload.productId = item.productId;

    const created = await MismatchReport.create(payload);
    queued.push({
      sku,
      usn,
      reason,
      status: "pending",
      reportId: created._id,
      alreadyQueued: false,
      productId: item.productId || null,
    });
  }

  return queued;
};

module.exports = {
  listMismatchReports,
  getMismatchReport,
  applyMismatchReport,
  enqueueUsnSaleMismatches,
};
