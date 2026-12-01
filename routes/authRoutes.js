const express = require("express");
const authMiddleware = require("../middleware/authMiddleware");

console.log("✅ authRoutes.js loaded");

const { updateOneSignalId, loginUser } = require("../controllers/authController");
const { registerUser } = require("../controllers/authRegistrationController");
const { adminLogin } = require("../controllers/adminAuthController");
const router = express.Router();

// ============================================================
// REGISTER
// ============================================================

router.post(
    "/register",
    registerUser
);

// ============================================================
// LOGIN
// ============================================================

router.post("/login", loginUser);

// Admin signs in with email/phone + password (no OTP).
router.post("/admin/login", adminLogin);

// ============================================================
// UPDATE ONESIGNAL ID
// ============================================================

router.put(
    "/update-onesignal",
  authMiddleware,
    updateOneSignalId
);

module.exports = router;
