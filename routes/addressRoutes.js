const express = require("express");
const authMiddleware = require("../middleware/authMiddleware");
const { requireSelfUserId } = require("../middleware/accessControl");

const {
  addAddress,
  getAddresses,
  updateAddress,
  deleteAddress,
  setDefaultAddress,
} = require("../controllers/addressController");

const router = express.Router();

// Add new address
router.post("/add",
  authMiddleware,
  requireSelfUserId, addAddress);

// Set default address
// PUT /api/addresses/:userId/default/:addressId
router.put("/:userId/default/:addressId",
  authMiddleware,
  requireSelfUserId, setDefaultAddress);

// Get all addresses of user
// GET /api/addresses/:userId
router.get("/:userId",
  authMiddleware,
  requireSelfUserId, getAddresses);

// Update address
// PUT /api/addresses/:userId/:addressId
router.put("/:userId/:addressId",
  authMiddleware,
  requireSelfUserId, updateAddress);

// Delete address
// DELETE /api/addresses/:userId/:addressId
router.delete("/:userId/:addressId",
  authMiddleware,
  requireSelfUserId, deleteAddress);

module.exports = router;