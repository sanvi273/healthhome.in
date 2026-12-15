const User = require("../models/user");
const Profile = require("../models/Profile");
const Doctor = require("../models/doctor");
const Lab = require("../models/lab");
const Pharmacy = require("../models/pharmacy");
const DoctorPrescriptionTemplate = require("../models/doctorPrescriptionTemplate");
const SampleCollector = require("../models/sampleCollector");
const Medicine = require("../models/medicine");
const Cart = require("../models/cartModel");
const LabTestCart = require("../models/labTestCartModel");
const Appointment = require("../models/Appointment");
const Prescription = require("../models/prescriptionModel");
const LabOrder = require("../models/labOrder");
const Order = require("../models/orderModel");
const ReconsultationOffer = require("../models/ReconsultationOffer");
const Payment = require("../models/Payment");
const Rating = require("../models/Rating");
const VideoCallSession = require("../models/VideoCallSession");
const TermsAcceptance = require("../models/termsAcceptance");
const DeviceRegistration = require("../models/DeviceRegistration");
const Verification = require("../models/verification");
const cloudinary = require("../config/cloudinary");
const {
  getFirebaseAuth,
  phoneLookupQuery,
  verifyFirebaseIdToken,
} = require("../services/firebaseAdminAuth");
const { verifyEmailLoginToken } = require("../services/emailOtpService");

// Exposed for focused tests. No secrets are stored here.
const deps = {
  getFirebaseAuth,
  verifyFirebaseIdToken,
  verifyEmailLoginToken,
  cloudinary,
};

// Stored phone ("9876543210" or "+<digits>") in the normalized form used by
// phoneLookupQuery ("919876543210").
function normalizedStoredPhone(phone) {
  const digits = String(phone || "").replace(/\D/g, "");
  return /^[6-9]\d{9}$/.test(digits) ? `91${digits}` : digits;
}

const models = {
  User,
  Profile,
  Doctor,
  Lab,
  Pharmacy,
  DoctorPrescriptionTemplate,
  SampleCollector,
  Medicine,
  Cart,
  LabTestCart,
  Appointment,
  Prescription,
  LabOrder,
  Order,
  ReconsultationOffer,
  Payment,
  Rating,
  VideoCallSession,
  TermsAcceptance,
  DeviceRegistration,
  Verification,
};

const professionalProfiles = {
  doctor: Doctor,
  laboratory: Lab,
  pharmacy: Pharmacy,
};

function unique(values) {
  return [...new Set(values.filter((value) => value !== undefined && value !== null && value !== ""))];
}

function matchesPhone(value, identity) {
  const variants = phoneLookupQuery(identity.normalizedPhone).$in;
  const candidate = String(value || "");
  return variants.some((variant) =>
    variant instanceof RegExp ? variant.test(candidate) : variant === candidate
  );
}

async function safeDelete(label, model, filter) {
  try {
    await model.deleteMany(filter);
  } catch (error) {
    console.warn("ACCOUNT DELETE CLEANUP WARNING", {
      collection: label,
      errorType: error.code || error.name || "UnknownError",
    });
  }
}

async function safeDeleteOne(label, model, filter) {
  try {
    await model.deleteOne(filter);
  } catch (error) {
    console.warn("ACCOUNT DELETE CLEANUP WARNING", {
      collection: label,
      errorType: error.code || error.name || "UnknownError",
    });
  }
}

async function safeFind(label, model, filter, select) {
  try {
    return await model.find(filter).select(select).lean();
  } catch (error) {
    console.warn("ACCOUNT DELETE CLEANUP WARNING", {
      collection: label,
      errorType: error.code || error.name || "UnknownError",
    });
    return [];
  }
}

function imageAsset(publicId, resourceType = "image") {
  if (!publicId) return null;
  return {
    publicId,
    resourceType: resourceType === "raw" ? "raw" : "image",
  };
}

function collectImageAssets(rows, path) {
  const assets = [];
  for (const row of rows || []) {
    const value = path(row);
    const list = Array.isArray(value) ? value : [value];
    for (const entry of list) {
      const asset = imageAsset(
        entry && (entry.publicId || entry.storagePublicId),
        entry && entry.resourceType,
      );
      if (asset) assets.push(asset);
    }
  }
  return assets;
}

async function safeDestroyImages(assets) {
  const seen = new Set();
  for (const asset of assets) {
    const key = `${asset.resourceType}:${asset.publicId}`;
    if (seen.has(key)) continue;
    seen.add(key);

    try {
      await deps.cloudinary.uploader.destroy(asset.publicId, {
        resource_type: asset.resourceType,
        invalidate: true,
      });
    } catch (error) {
      console.warn("ACCOUNT DELETE IMAGE WARNING", {
        errorType: error.code || error.name || "UnknownError",
      });
    }
  }
}

function firebaseErrorStatus(error) {
  if (!error) return 500;
  if (error.code === "FIREBASE_PHONE_MISSING") return 400;
  if (error.code === "FIREBASE_ID_TOKEN_INVALID" || String(error.code || "").startsWith("auth/id-token")) return 401;
  if (String(error.code || "").startsWith("FIREBASE_ADMIN_")) return 503;
  return 401;
}

async function deleteAccount(req, res) {
  try {
    const idToken = (req.body && req.body.idToken) || "";
    const emailToken = (req.body && req.body.emailToken) || "";
    if (emailToken) {
      return deleteEmailAccount(req, res, emailToken);
    }
    if (typeof idToken !== "string" || idToken.trim().length < 20) {
      return res.status(400).json({
        success: false,
        message: "A valid Firebase session is required to delete the account.",
      });
    }

    let identity;
    try {
      identity = await deps.verifyFirebaseIdToken(idToken.trim());
    } catch (error) {
      return res.status(firebaseErrorStatus(error)).json({
        success: false,
        message:
          error.code === "FIREBASE_ADMIN_UNAVAILABLE"
            ? "Account deletion is temporarily unavailable. Please try again later."
            : "Your session is invalid or expired. Please sign in again.",
      });
    }

    const userId = String(req.user && req.user.id || "");
    const user = await models.User.findById(userId)
      .select("role phone profileImagePublicId")
      .lean();

    if (!user) {
      return res.status(404).json({
        success: false,
        message: "Account not found. Please sign in again.",
      });
    }

    if (!matchesPhone(user.phone, identity)) {
      return res.status(403).json({
        success: false,
        message: "The verified phone number does not match this account.",
      });
    }

    // Remove the Firebase identity first. If this fails, no Mongo data has been
    // touched yet, so the user can safely retry.
    try {
      await deps.getFirebaseAuth().deleteUser(identity.uid);
    } catch (error) {
      if (error.code !== "auth/user-not-found") {
        console.warn("ACCOUNT DELETE FIREBASE WARNING", {
          errorType: error.code || error.name || "UnknownError",
        });
        return res.status(502).json({
          success: false,
          message: "Could not delete the sign-in account. Please try again later.",
        });
      }
    }

    return deleteAccountData(req, res, user, userId, identity);
  } catch (error) {
    console.error("ACCOUNT DELETE FAILED", { errorType: error.code || error.name || "UnknownError" });
    return res.status(500).json({
      success: false,
      message: "Could not delete the account. Please try again later.",
    });
  }
}

// Email accounts confirm deletion with a fresh code sent to their email.
// They have no Firebase sign-in account to remove.
async function deleteEmailAccount(req, res, emailToken) {
  let proof;
  try {
    proof = deps.verifyEmailLoginToken(emailToken);
  } catch (_) {
    return res.status(401).json({
      success: false,
      message: "Your email code expired. Please ask for a new code.",
    });
  }
  const userId = String(req.user && req.user.id || "");
  const user = await models.User.findById(userId)
    .select("role phone email authProvider profileImagePublicId")
    .lean();
  if (!user) {
    return res.status(404).json({
      success: false,
      message: "Account not found. Please sign in again.",
    });
  }
  if (String(user.email || "").toLowerCase() !== proof.email ||
      !["email", "google"].includes(user.authProvider)) {
    return res.status(403).json({
      success: false,
      message: "The verified email does not match this account.",
    });
  }
  return deleteAccountData(req, res, user, userId, {
    normalizedPhone: normalizedStoredPhone(user.phone),
  });
}

async function deleteAccountData(req, res, user, userId, identity) {
  try {
    const phoneQuery = phoneLookupQuery(identity.normalizedPhone);
    const objectIdQuery = { $in: [userId] };
    const stringIdQuery = { $in: [userId] };

    const imageAssets = [imageAsset(user.profileImagePublicId)].filter(Boolean);
    let professionalProfile = null;
    let patientProfile = null;

    if (user.role === "patient") {
      patientProfile = await models.Profile.findOne({ userId: phoneQuery }).lean().catch(() => null);
      const patientImageAsset = imageAsset(
        patientProfile && patientProfile.profileImagePublicId
      );
      if (patientImageAsset) imageAssets.push(patientImageAsset);

      const appointmentFilter = {
        $or: [{ patientId: objectIdQuery }, { patientPhone: phoneQuery }],
      };
      const appointments = await safeFind(
        "Appointment",
        models.Appointment,
        appointmentFilter,
        "reports.storagePublicId reports.resourceType"
      );
      imageAssets.push(
        ...collectImageAssets(appointments, (row) => row && row.reports)
      );

      await safeDelete("Profile", models.Profile, { userId: phoneQuery });
      await safeDelete("Cart", models.Cart, { patientPhone: phoneQuery });
      await safeDelete("LabTestCart", models.LabTestCart, {
        $or: [{ patientId: objectIdQuery }, { patientPhone: phoneQuery }],
      });
      await safeDelete("Appointment", models.Appointment, appointmentFilter);
      await safeDelete("Prescription", models.Prescription, {
        $or: [{ patientId: stringIdQuery }, { patientPhone: phoneQuery }],
      });
      await safeDelete("LabOrder", models.LabOrder, {
        $or: [{ patientId: stringIdQuery }, { patientPhone: phoneQuery }],
      });
      await safeDelete("Order", models.Order, {
        $or: [{ patientId: stringIdQuery }, { patientPhone: phoneQuery }],
      });
      await safeDelete("ReconsultationOffer", models.ReconsultationOffer, {
        $or: [{ patientId: objectIdQuery }, { patientPhone: phoneQuery }],
      });
      await safeDelete("VideoCallSession", models.VideoCallSession, {
        patientId: objectIdQuery,
      });
      await safeDelete("Payment", models.Payment, {
        $or: [{ userId: stringIdQuery }, { userPhone: phoneQuery }],
      });
      await safeDelete("Rating", models.Rating, { patientId: objectIdQuery });
    } else if (professionalProfiles[user.role]) {
      const ProfileModel = professionalProfiles[user.role];
      const profileQuery = {
        $or: [
          { userId: userId },
          {
            phone: phoneQuery,
            $or: [{ userId: null }, { userId: { $exists: false } }],
          },
        ],
      };

      professionalProfile = await ProfileModel.findOne(profileQuery).lean().catch(() => null);
      const professionalImageAsset = imageAsset(
        professionalProfile && professionalProfile.profileImagePublicId
      );
      if (professionalImageAsset) imageAssets.push(professionalImageAsset);

      await safeDeleteOne("ProfessionalProfile", ProfileModel, profileQuery);

      if (user.role === "doctor" && professionalProfile) {
        await safeDelete("DoctorPrescriptionTemplate", models.DoctorPrescriptionTemplate, {
          doctorId: { $in: [professionalProfile._id] },
        });
      }

      if (user.role === "laboratory" && professionalProfile) {
        await safeDelete("SampleCollector", models.SampleCollector, {
          labId: { $in: [String(professionalProfile._id)] },
        });
      }

      if (user.role === "pharmacy") {
        await safeDelete("Medicine", models.Medicine, { pharmacyPhone: phoneQuery });
      }
    }

    const verificationDocs = await safeFind(
      "Verification",
      models.Verification,
      { userId: objectIdQuery },
      "documents.publicId"
    );
    imageAssets.push(
      ...collectImageAssets(verificationDocs, (row) => row && row.documents)
    );

    await safeDelete("Verification", models.Verification, { userId: objectIdQuery });
    await safeDelete("TermsAcceptance", models.TermsAcceptance, { userId: objectIdQuery });
    await safeDelete("DeviceRegistration", models.DeviceRegistration, { userId: objectIdQuery });
    await safeDeleteOne("User", models.User, { _id: userId });
    await safeDestroyImages(imageAssets);

    return res.status(200).json({
      success: true,
      message: "Your account and related data have been deleted.",
    });
  } catch (error) {
    console.error("ACCOUNT DELETE ERROR", { errorType: error.code || error.name || "UnknownError" });
    return res.status(500).json({
      success: false,
      message: "Could not delete the account. Please try again later.",
    });
  }
}

module.exports = {
  deleteAccount,
  deps,
  models,
  _test: {
    matchesPhone,
    unique,
  },
};
