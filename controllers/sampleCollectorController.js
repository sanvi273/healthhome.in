const mongoose = require("mongoose");
const SampleCollector = require("../models/sampleCollector");
const { loadAuthUser, findOwnedLab } = require("../middleware/accessControl");

const EDITABLE_FIELDS = ["name", "phone", "address", "status", "availability"];

// Digits only, last 10 digits, so "+91 98765 43210" and "9876543210" match.
const phoneDigits = (value) => String(value || "").replace(/\D/g, "").slice(-10);

// Returns the lab id the signed-in user may manage, or sends an error and returns null.
// Admins may manage any lab (labId comes from the request in that case).
async function resolveManagedLabId(req, res, requestedLabId) {
  const user = await loadAuthUser(req);
  if (!user) {
    res.status(401).json({ message: "Please log in again." });
    return null;
  }
  if (user.role === "admin") {
    if (!requestedLabId) {
      res.status(400).json({ message: "labId is required" });
      return null;
    }
    return String(requestedLabId);
  }
  const lab = await findOwnedLab(user);
  if (!lab) {
    res.status(403).json({ message: "A laboratory profile is not linked to this account." });
    return null;
  }
  if (requestedLabId && String(requestedLabId) !== String(lab._id)) {
    res.status(403).json({ message: "You can only manage collectors of your own laboratory." });
    return null;
  }
  return String(lab._id);
}

// Loads a collector by :id and checks it belongs to the signed-in lab.
async function loadOwnedCollector(req, res) {
  const { id } = req.params;
  if (!mongoose.Types.ObjectId.isValid(id)) {
    res.status(400).json({ message: "Invalid collector id" });
    return null;
  }
  const collector = await SampleCollector.findById(id);
  if (!collector) {
    res.status(404).json({ message: "Collector not found" });
    return null;
  }
  const labId = await resolveManagedLabId(req, res, collector.labId);
  if (!labId) return null;
  return collector;
}

// ============================================================
// ADD COLLECTOR
// ============================================================

const addSampleCollector = async (req, res) => {
  try {
    const name = String(req.body.name || "").trim();
    const phone = String(req.body.phone || "").trim();
    const address = String(req.body.address || "").trim();
    const labName = String(req.body.labName || "").trim();

    if (!name || !phone) {
      return res.status(400).json({ message: "Name and phone are required" });
    }
    if (phoneDigits(phone).length !== 10) {
      return res.status(400).json({ message: "Enter a valid 10-digit phone number" });
    }

    const labId = await resolveManagedLabId(req, res, req.body.labId);
    if (!labId) return;

    const existing = await SampleCollector.find({ labId }).select("phone").lean();
    if (existing.some((c) => phoneDigits(c.phone) === phoneDigits(phone))) {
      return res.status(409).json({
        message: "A collector with this phone number is already added.",
      });
    }

    const collector = await SampleCollector.create({
      name,
      phone,
      address,
      labId,
      labName,
    });

    res.status(201).json(collector);
  } catch (error) {
    console.error("ADD SAMPLE COLLECTOR ERROR:", error.message);
    res.status(500).json({ message: "Could not add the collector. Please try again." });
  }
};

// ============================================================
// GET COLLECTORS FOR LAB
// ============================================================

const getSampleCollectors = async (req, res) => {
  try {
    const { labId } = req.params;

    const collectors = await SampleCollector.find({ labId }).sort({ createdAt: -1 });

    res.json(collectors);
  } catch (error) {
    console.error("GET SAMPLE COLLECTORS ERROR:", error.message);
    res.status(500).json({ message: "Could not load collectors." });
  }
};

// ============================================================
// UPDATE COLLECTOR
// ============================================================

const updateSampleCollector = async (req, res) => {
  try {
    const collector = await loadOwnedCollector(req, res);
    if (!collector) return;

    for (const field of EDITABLE_FIELDS) {
      if (req.body[field] !== undefined) {
        collector[field] = typeof req.body[field] === "string"
          ? req.body[field].trim()
          : req.body[field];
      }
    }

    await collector.save();
    res.json(collector);
  } catch (error) {
    if (error.name === "ValidationError") {
      return res.status(400).json({ message: error.message });
    }
    console.error("UPDATE SAMPLE COLLECTOR ERROR:", error.message);
    res.status(500).json({ message: "Could not update the collector." });
  }
};

// ============================================================
// DELETE COLLECTOR
// ============================================================

const deleteSampleCollector = async (req, res) => {
  try {
    const collector = await loadOwnedCollector(req, res);
    if (!collector) return;

    if (collector.availability === "Busy") {
      return res.status(409).json({
        message:
          "This collector is on an active booking. Finish or reassign that booking before deleting.",
      });
    }

    await collector.deleteOne();

    res.json({ message: "Collector deleted successfully" });
  } catch (error) {
    console.error("DELETE SAMPLE COLLECTOR ERROR:", error.message);
    res.status(500).json({ message: "Could not delete the collector." });
  }
};

module.exports = {
  addSampleCollector,
  getSampleCollectors,
  updateSampleCollector,
  deleteSampleCollector,
};
