const mongoose = require("mongoose");

// One pending email sign-in code per address. Only a hash of the code is
// stored, and MongoDB deletes the record once it expires.
const emailOtpSchema = new mongoose.Schema({
  _id: { type: String, required: true },
  codeHash: { type: String, required: true },
  sentAt: { type: Date, required: true },
  attempts: { type: Number, default: 0 },
  expiresAt: { type: Date, required: true, index: { expires: 0 } },
}, { versionKey: false });

module.exports = mongoose.models.EmailOtp || mongoose.model("EmailOtp", emailOtpSchema);
