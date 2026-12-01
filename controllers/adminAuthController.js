const crypto = require("crypto");
const jwt = require("jsonwebtoken");
const User = require("../models/user");
const AuthRateLimit = require("../models/authRateLimit");

// Admin signs in with email or phone + password. The ONLY accepted
// credentials are ADMIN_EMAIL / ADMIN_PHONE and ADMIN_PASSWORD from the
// server's environment (.env locally, Environment settings on Render).
// There is no admin sign-up. Every other role uses Firebase phone OTP.
//
// The admin's User record (created by createAdmin.js) is still required,
// because sessions and admin-only APIs are tied to that account.

const MAX_FAILED_ATTEMPTS = 5;
const LOCK_WINDOW_MS = 15 * 60 * 1000;
const ADMIN_TOKEN_TTL = "12h";

const ipWindows = new Map();
function allowIp(ip) {
  const now = Date.now();
  const key = String(ip || "unknown").slice(0, 64);
  const entry = ipWindows.get(key) || { start: now, count: 0 };
  if (now - entry.start > LOCK_WINDOW_MS) {
    entry.start = now;
    entry.count = 0;
  }
  entry.count += 1;
  ipWindows.set(key, entry);
  return entry.count <= 30;
}

const digest = (value) => crypto.createHash("sha256").update(String(value)).digest();
// Constant-time comparison so response timing does not leak the secret.
const safeEqual = (a, b) => crypto.timingSafeEqual(digest(a), digest(b));

const localPhone = (value) => {
  const digits = String(value || "").replace(/\D/g, "").replace(/^0+/, "");
  return /^91[6-9]\d{9}$/.test(digits) ? digits.slice(2) : digits;
};

function phoneVariants(value) {
  const local = localPhone(value);
  if (local.length < 8 || local.length > 15) return [];
  return [...new Set([local, `91${local}`, `+91${local}`, `+${local}`])];
}

function configuredAdmin() {
  const email = String(process.env.ADMIN_EMAIL || "").trim().toLowerCase();
  const phone = String(process.env.ADMIN_PHONE || "").trim();
  const password = String(process.env.ADMIN_PASSWORD || "");
  if (!password || (!email && !phone)) return null;
  return { email, phone, password };
}

function identifierMatches(identifier, admin) {
  if (identifier.includes("@")) {
    return Boolean(admin.email) && safeEqual(identifier, admin.email);
  }
  const given = localPhone(identifier);
  return Boolean(admin.phone) && given.length >= 8 && safeEqual(given, localPhone(admin.phone));
}

function failureKey(identifier) {
  const hash = crypto.createHash("sha256").update(`admin-login:${identifier}`).digest("hex");
  return `admin-login:${hash}`;
}

async function failedAttempts(key) {
  const entry = await AuthRateLimit.findById(key).select("count expiresAt").lean();
  if (!entry || (entry.expiresAt && new Date(entry.expiresAt) <= new Date())) return 0;
  return entry.count || 0;
}

async function recordFailure(key) {
  await AuthRateLimit.findOneAndUpdate(
    { _id: key },
    { $inc: { count: 1 }, $setOnInsert: { expiresAt: new Date(Date.now() + LOCK_WINDOW_MS) } },
    { upsert: true, new: true },
  );
}

const ADMIN_FIELDS =
  "name email role phone profileImage accountStatus verificationStatus verificationId addresses";

// Used when the .env email already belongs to another account.
const ENV_ADMIN_FALLBACK_EMAIL = "env-admin@admin.healthhome.invalid";

function adminIdentities(admin) {
  const identities = [{ email: ENV_ADMIN_FALLBACK_EMAIL }];
  const phones = phoneVariants(admin.phone);
  if (phones.length) identities.push({ phone: { $in: phones } });
  if (admin.email) identities.push({ email: admin.email });
  return identities;
}

// The .env credentials are the source of truth, so the admin account is
// created on the first successful sign-in instead of needing createAdmin.js.
// Sign-in is always checked against .env, so the admin record does not need
// to share a phone/email with anyone: if a patient or professional already
// uses the .env phone or email, that account is left untouched and the admin
// record is created without it.
async function ensureAdminAccount(admin) {
  const identities = adminIdentities(admin);
  const existing = await User.findOne({ role: "admin", $or: identities }).select(ADMIN_FIELDS);
  if (existing) return { user: existing };

  const phone = localPhone(admin.phone);
  const phones = phoneVariants(admin.phone);
  const phoneTaken = phones.length
    ? Boolean(await User.findOne({ phone: { $in: phones } }).select("_id").lean())
    : false;
  const emailTaken = admin.email
    ? Boolean(await User.findOne({ email: admin.email }).select("_id").lean())
    : false;

  const created = await User.create({
    name: "HealthHome Admin",
    email: admin.email && !emailTaken
      ? admin.email
      : ENV_ADMIN_FALLBACK_EMAIL,
    phone: phone && !phoneTaken ? phone : "",
    role: "admin",
    accountStatus: "ACTIVE",
    verificationStatus: "NOT_REQUIRED",
  });
  return { user: created };
}

// Later sign-ins find the admin record by role when it was created without
// the shared phone/email.
async function findOnlyAdmin() {
  const admins = await User.find({ role: "admin" }).select(ADMIN_FIELDS).limit(2);
  return admins.length === 1 ? admins[0] : null;
}

const adminLogin = async (req, res) => {
  try {
    if (!allowIp(req.ip)) {
      return res.status(429).json({ success: false, message: "Too many sign-in attempts. Please try again later." });
    }

    const admin = configuredAdmin();
    if (!admin) {
      console.error("ADMIN LOGIN: ADMIN_PASSWORD and ADMIN_EMAIL or ADMIN_PHONE are not set.");
      return res.status(503).json({
        success: false,
        code: "ADMIN_LOGIN_NOT_CONFIGURED",
        message: "Admin login is not configured on the server.",
      });
    }

    const identifier = typeof req.body?.identifier === "string"
      ? req.body.identifier.trim().toLowerCase()
      : "";
    const password = typeof req.body?.password === "string" ? req.body.password : "";

    if (identifier.length < 3 || identifier.length > 254 || !password || password.length > 200) {
      return res.status(400).json({ success: false, message: "Enter your admin email or phone and password." });
    }

    const key = failureKey(identifier);
    if (await failedAttempts(key) >= MAX_FAILED_ATTEMPTS) {
      return res.status(429).json({
        success: false,
        code: "ADMIN_LOGIN_LOCKED",
        message: "Too many failed attempts. Please wait 15 minutes and try again.",
      });
    }

    // Evaluate both checks every time so timing does not reveal which part failed.
    const idOk = identifierMatches(identifier, admin);
    const passwordOk = safeEqual(password, admin.password);
    if (!idOk || !passwordOk) {
      await recordFailure(key);
      return res.status(401).json({
        success: false,
        code: "INVALID_ADMIN_CREDENTIALS",
        message: "Incorrect admin email/phone or password.",
      });
    }

    const user = (await User.findOne({ role: "admin", $or: adminIdentities(admin) }).select(ADMIN_FIELDS)) ||
      (await findOnlyAdmin()) ||
      (await ensureAdminAccount(admin)).user;

    if (user.accountStatus !== "ACTIVE") {
      return res.status(403).json({ success: false, message: "This admin account is suspended." });
    }

    await AuthRateLimit.deleteOne({ _id: key });

    const token = jwt.sign(
      { id: user._id, role: "admin", verificationStatus: user.verificationStatus },
      process.env.JWT_SECRET,
      { expiresIn: ADMIN_TOKEN_TTL },
    );

    return res.status(200).json({
      success: true,
      message: "Login successful",
      token,
      user: {
        _id: user._id,
        name: user.name,
        email: user.email,
        role: user.role,
        phone: user.phone,
        profileImage: user.profileImage,
        accountStatus: user.accountStatus,
        verificationStatus: user.verificationStatus,
        verificationId: user.verificationId,
        addresses: user.addresses,
      },
    });
  } catch (error) {
    console.error("ADMIN LOGIN ERROR:", error.message);
    return res.status(500).json({ success: false, message: "Unable to sign in right now. Please try again." });
  }
};

module.exports = { adminLogin, MAX_FAILED_ATTEMPTS };
