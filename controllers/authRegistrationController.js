const jwt = require("jsonwebtoken");
const { sessionTokenOptions } = require("../utils/sessionToken");
const User = require("../models/user");
const AuthRateLimit = require("../models/authRateLimit");
const Verification = require("../models/verification");
const { generateVerificationId } = require("./authController");
const firebaseAdminAuth = require("../services/firebaseAdminAuth");
const termsAcceptanceService = require("../services/termsAcceptanceService");

const ipWindows = new Map();

function normalizeRole(value) {
  const role = String(value || "").trim().toLowerCase();
  return role === "lab" ? "laboratory" : role;
}

function allowIp(ip) {
  const now = Date.now();
  const entry = ipWindows.get(ip) || { start: now, count: 0 };
  if (now - entry.start > 60 * 60 * 1000) {
    entry.start = now;
    entry.count = 0;
  }
  entry.count += 1;
  ipWindows.set(ip, entry);
  return entry.count <= 30;
}

async function incrementPhoneRateLimit(phone) {
  const bucket = Math.floor(Date.now() / (60 * 60 * 1000));
  const valueHash = require("crypto")
    .createHash("sha256")
    .update(`phone:${phone}`)
    .digest("hex");
  const id = `phone:${valueHash}:${bucket}`;
  const expiresAt = new Date((bucket + 1) * 60 * 60 * 1000 + 60 * 1000);
  const counter = await AuthRateLimit.findOneAndUpdate(
    { _id: id },
    { $inc: { count: 1 }, $setOnInsert: { expiresAt } },
    { upsert: true, new: true },
  );
  if (counter.count > 5) throw new Error("AUTH_RATE_LIMIT");
}

async function createRegisteredAccount(data, termsAcceptanceId) {
  const currentTerms = termsAcceptanceService.getCurrentTerms(data.role);
  const acceptance = await termsAcceptanceService.findAcceptanceById(
    termsAcceptanceId,
    data.role,
    currentTerms,
    { requireUnassigned: true },
  );
  if (!acceptance) throw new Error("TERMS_ACCEPTANCE_REQUIRED");

  const professional = ["doctor", "laboratory", "pharmacy"].includes(data.role);
  const verificationId = professional ? await generateVerificationId(data.role) : "";
  // Firebase proves phone ownership. Mongo keeps the HealthHome identity and
  // profile data; there is deliberately no local password for new accounts.
  const user = await User.create({
    name: data.name,
    email: data.email,
    role: data.role,
    phone: data.phone,
    authProvider: data.authProvider,
    ...(data.googleUid ? { googleUid: data.googleUid } : {}),
    phoneVerified: data.phoneVerified,
    accountStatus: "ACTIVE",
    verificationStatus: professional ? "PENDING" : "NOT_REQUIRED",
    verificationId,
    addresses: [{
      label: data.label,
      fullAddress: data.fullAddress,
      landmark: data.landmark,
      city: data.city,
      state: data.state,
      pincode: data.pincode,
      latitude: data.latitude,
      longitude: data.longitude,
      isDefault: true,
    }],
  });

  try {
    if (professional) {
      await Verification.create({
        userId: user._id,
        verificationId,
        role: data.role,
        professionalName: user.name,
        licenseNumber: "",
        organizationName: "",
        address: "",
        documents: [],
        notes: "",
        status: "PENDING",
      });
    }

    const acceptanceLinked = await termsAcceptanceService.associateAcceptance(
      termsAcceptanceId,
      user._id,
      data.role,
      currentTerms,
    );
    if (!acceptanceLinked) throw new Error("TERMS_ACCEPTANCE_LINK_FAILED");
  } catch (error) {
    if (professional) await Verification.deleteOne({ userId: user._id, verificationId });
    await User.findByIdAndDelete(user._id);
    throw error;
  }

  return { user, professional };
}

const registerUser = async (req, res) => {
  try {
    if (!allowIp(req.ip || "unknown")) {
      return res.status(429).json({ success: false, message: "Please try again later." });
    }

    const {
      idToken,
      name,
      role,
      label,
      fullAddress,
      landmark,
      city,
      state,
      pincode,
      latitude,
      longitude,
      termsAcceptanceToken,
      phone,
    } = req.body || {};

    // Phone sign-up: Firebase verified the number with OTP.
    // Google sign-up: Google verified the email; the mobile number is
    // entered once here (not OTP-verified) and must not belong to another
    // account.
    const identity = await firebaseAdminAuth.verifyFirebaseIdentity(idToken);
    const isGoogle = identity.method === "google";
    const normalizedRole = normalizeRole(role);
    const normalizedName = String(name || "").trim();
    const normalizedLabel = String(label || "").trim();
    const normalizedAddress = String(fullAddress || "").trim();
    const normalizedCity = String(city || "").trim();
    const normalizedState = String(state || "").trim();
    const normalizedPincode = String(pincode || "").trim();

    if (!normalizedName ||
        !["patient", "doctor", "laboratory", "pharmacy"].includes(normalizedRole) ||
        !normalizedLabel || !normalizedAddress || !normalizedCity || !normalizedState ||
        !/^\d{6}$/.test(normalizedPincode)) {
      return res.status(400).json({ success: false, message: "Please complete all required registration fields." });
    }

    const currentTerms = termsAcceptanceService.getCurrentTerms(normalizedRole);
    const termsAcceptance = await termsAcceptanceService.findAcceptanceToken(
      termsAcceptanceToken,
      normalizedRole,
      currentTerms,
    );
    if (!termsAcceptance) {
      return res.status(428).json({
        success: false,
        code: "TERMS_ACCEPTANCE_REQUIRED",
        message: "Please review and accept the current terms for this role before registering.",
      });
    }

    let normalizedPhone;
    let storedPhone;
    let email;
    if (isGoogle) {
      const digits = String(phone || "").replace(/\D/g, "");
      const local = digits.length === 12 && digits.startsWith("91") ? digits.slice(2) : digits;
      if (!/^[6-9]\d{9}$/.test(local)) {
        return res.status(400).json({
          success: false,
          code: "PHONE_REQUIRED",
          message: "Enter a valid 10-digit mobile number.",
        });
      }
      normalizedPhone = `91${local}`;
      storedPhone = local;
      email = identity.email;

      const googleTaken = await User.findOne({
        $or: [{ googleUid: identity.uid }, { email }],
      }).select("_id").lean();
      if (googleTaken) {
        return res.status(409).json({
          success: false,
          code: "ACCOUNT_ALREADY_EXISTS",
          message: "This Google account already has a HealthHome account. Please log in instead.",
        });
      }
      const phoneTaken = await User.findOne({
        phone: firebaseAdminAuth.phoneLookupQuery(normalizedPhone),
      }).select("_id").lean();
      if (phoneTaken) {
        return res.status(409).json({
          success: false,
          code: "PHONE_IN_USE",
          message: "This mobile number is already registered. Log in with that number, or use a different number.",
        });
      }
    } else {
      normalizedPhone = identity.normalizedPhone;
      storedPhone = identity.storedPhone;
      const digits = storedPhone.replace(/\D/g, "");
      // Phone accounts have no real email; use one that can never belong to
      // a real mailbox (older accounts used <digits>@gmail.com).
      email = `${digits}@phone.healthhome.invalid`;
      const exists = await User.findOne({
        $or: [
          { email },
          { email: `${digits}@gmail.com` },
          { phone: firebaseAdminAuth.phoneLookupQuery(normalizedPhone) },
        ],
      }).select("_id").lean();
      if (exists) {
        return res.status(409).json({
          success: false,
          code: "ACCOUNT_ALREADY_EXISTS",
          message: "An account already uses that phone number. Please sign in instead.",
        });
      }
    }

    await incrementPhoneRateLimit(normalizedPhone);
    const registrationData = {
      name: normalizedName,
      email,
      role: normalizedRole,
      phone: storedPhone,
      authProvider: isGoogle ? "google" : "phone",
      googleUid: isGoogle ? identity.uid : undefined,
      phoneVerified: !isGoogle,
      label: normalizedLabel,
      fullAddress: normalizedAddress,
      landmark: String(landmark || "").trim(),
      city: normalizedCity,
      state: normalizedState,
      pincode: normalizedPincode,
      latitude: latitude == null || latitude === "" ? null : Number(latitude),
      longitude: longitude == null || longitude === "" ? null : Number(longitude),
    };
    const { user, professional } = await createRegisteredAccount(
      registrationData,
      termsAcceptance._id,
    );
    const token = jwt.sign(
      { id: user._id, role: user.role, verificationStatus: user.verificationStatus },
      process.env.JWT_SECRET,
      sessionTokenOptions(user.role),
    );

    return res.status(201).json({
      success: true,
      registered: true,
      message: professional
        ? "Registration submitted. Your account is pending verification."
        : "Account created successfully.",
      token,
      user: {
        _id: user._id,
        name: user.name,
        email: user.email,
        role: user.role,
        phone: user.phone,
        accountStatus: user.accountStatus,
        verificationStatus: user.verificationStatus,
        verificationId: user.verificationId,
      },
    });
  } catch (error) {
    if (error.code === "FIREBASE_ADMIN_CONFIG" ||
        error.code === "FIREBASE_ADMIN_UNAVAILABLE" ||
        error.code === "FIREBASE_ADMIN_PROJECT_MISMATCH") {
      console.error("FIREBASE ADMIN AUTH CONFIGURATION ERROR", error.code);
      return res.status(503).json({
        success: false,
        code: "FIREBASE_AUTH_UNAVAILABLE",
        message: "Phone sign-in is temporarily unavailable. Please try again later.",
      });
    }
    if (error.code === "GOOGLE_EMAIL_NOT_VERIFIED") {
      return res.status(401).json({
        success: false,
        code: "GOOGLE_EMAIL_NOT_VERIFIED",
        message: "Please verify your Google account email, then try again.",
      });
    }
    if (error.code === "FIREBASE_ID_TOKEN_INVALID" ||
        error.code === "FIREBASE_PHONE_MISSING" ||
        String(error.code || "").startsWith("auth/")) {
      return res.status(401).json({
        success: false,
        code: "FIREBASE_ID_TOKEN_INVALID",
        message: "Your sign-in expired. Please sign in again.",
      });
    }
    if (error.message === "AUTH_RATE_LIMIT") {
      return res.status(429).json({ success: false, message: "Too many registration requests. Please try later." });
    }
    if (error.message === "TERMS_ACCEPTANCE_REQUIRED") {
      return res.status(428).json({
        success: false,
        code: "TERMS_ACCEPTANCE_REQUIRED",
        message: "Please review and accept the current terms before registering.",
      });
    }
    if (error.message === "TERMS_ACCEPTANCE_LINK_FAILED") {
      return res.status(409).json({
        success: false,
        message: "Unable to link your terms acceptance. Please accept the current terms and register again.",
      });
    }
    if (error.code === 11000) {
      return res.status(409).json({
        success: false,
        code: "ACCOUNT_ALREADY_EXISTS",
        message: "An account already uses that phone number or Google account. Please sign in instead.",
      });
    }
    console.error("REGISTRATION FAILED", error.message);
    return res.status(500).json({ success: false, message: "Unable to complete registration. Please try again." });
  }
};

module.exports = { registerUser };
