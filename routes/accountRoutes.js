const express = require("express");
const authMiddleware = require("../middleware/authMiddleware");
const { deleteAccount } = require("../controllers/accountDeletionController");

const router = express.Router();

router.delete("/", authMiddleware, deleteAccount);

// Compatibility alias for clients/proxies that cannot send a DELETE body.
router.post("/delete", authMiddleware, deleteAccount);

module.exports = router;
