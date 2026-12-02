const express = require("express");

const router = express.Router();
const authMiddleware = require("../middleware/authMiddleware");

const {
  addSampleCollector,
  getSampleCollectors,
  updateSampleCollector,
  deleteSampleCollector,
} = require("../controllers/sampleCollectorController");


// ============================================================
// ADD COLLECTOR
// ============================================================

router.post(
  "/add",
  authMiddleware,
  addSampleCollector
);


// ============================================================
// GET COLLECTORS BY LAB
// ============================================================

router.get(
  "/lab/:labId",
  getSampleCollectors
);


// ============================================================
// UPDATE COLLECTOR
// ============================================================

router.put(
  "/:id",
  authMiddleware,
  updateSampleCollector
);


// ============================================================
// DELETE COLLECTOR
// ============================================================

router.delete(
  "/:id",
  authMiddleware,
  deleteSampleCollector
);


module.exports = router;