const jwt = require("jsonwebtoken");

// Patients, doctors, labs and pharmacies stay signed in until they tap
// Log out, so their login has no expiry date. Admin logins still expire
// after 12 hours because the admin panel controls the whole platform.
const ADMIN_SESSION_TTL = "12h";

const sessionTokenOptions = (role) =>
  role === "admin" ? { expiresIn: ADMIN_SESSION_TTL } : {};

const signSessionToken = (user) =>
  jwt.sign(
    {
      id: user._id,
      role: user.role,
      verificationStatus: user.verificationStatus,
    },
    process.env.JWT_SECRET,
    sessionTokenOptions(user.role),
  );

module.exports = { signSessionToken, sessionTokenOptions, ADMIN_SESSION_TTL };
