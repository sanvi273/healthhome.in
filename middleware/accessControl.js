// Ownership / role checks shared by routes that previously trusted IDs or
// phone numbers taken from the URL or request body.
//
// Every middleware here must run after authMiddleware (req.user.id is set).
// Roles are read from the database, not from the JWT, so a role change or
// suspension takes effect immediately.

const mongoose = require("mongoose");
const User = require("../models/user");
const Doctor = require("../models/doctor");
const Lab = require("../models/lab");
const Pharmacy = require("../models/pharmacy");
const Appointment = require("../models/Appointment");
const LabOrder = require("../models/labOrder");
const Order = require("../models/orderModel");
const Prescription = require("../models/prescriptionModel");

const isObjectId = (value) =>
  typeof value === "string" && mongoose.Types.ObjectId.isValid(value) &&
  /^[a-f\d]{24}$/i.test(value);

// Indian numbers are stored both as 10 digits and as 91XXXXXXXXXX / +91...
const phoneKey = (value) => {
  const digits = String(value || "").replace(/\D/g, "").replace(/^0+/, "");
  return /^91[6-9]\d{9}$/.test(digits) ? digits.slice(2) : digits;
};

const phonesMatch = (a, b) => {
  const left = phoneKey(a);
  return left.length >= 8 && left === phoneKey(b);
};

const deny = (res, status, message) =>
  res.status(status).json({ success: false, message });

async function loadAuthUser(req) {
  if (req.authUser !== undefined) return req.authUser;
  if (!req.user || !req.user.id || !isObjectId(String(req.user.id))) {
    req.authUser = null;
    return null;
  }
  const user = await User.findById(req.user.id)
    .select("_id role phone accountStatus verificationStatus")
    .lean();
  req.authUser = user || null;
  return req.authUser;
}

const isActiveAdmin = (user) =>
  Boolean(user) && user.role === "admin" && user.accountStatus === "ACTIVE";

// Same ownership rule used by the existing doctor/lab/pharmacy controllers:
// linked by userId, or a legacy profile without userId linked by phone.
const ownedProfileQuery = (user) => {
  const clauses = [{ userId: user._id }];
  if (user.phone) {
    clauses.push({ userId: null, phone: user.phone });
  }
  return { $or: clauses };
};

async function doctorOwnsProfile(user, doctorId) {
  if (!user || user.role !== "doctor" || !isObjectId(String(doctorId || ""))) {
    return false;
  }
  const doctor = await Doctor.findOne({ _id: doctorId, ...ownedProfileQuery(user) })
    .select("_id")
    .lean();
  return Boolean(doctor);
}

async function findOwnedLab(user) {
  if (!user || user.role !== "laboratory") return null;
  return Lab.findOne(ownedProfileQuery(user)).select("_id").lean();
}

async function pharmacyOwnsOrder(user, pharmacyId) {
  if (!user || user.role !== "pharmacy" || !pharmacyId) return false;
  const pharmacy = await Pharmacy.findOne({
    _id: pharmacyId,
    $or: [{ userId: user._id }, { phone: user.phone }],
  }).select("_id").lean();
  return Boolean(pharmacy);
}

async function canAccessAppointment(user, appointment) {
  if (!user || !appointment) return false;
  if (isActiveAdmin(user)) return true;
  if (user.role === "patient") {
    return (
      (appointment.patientId && String(appointment.patientId) === String(user._id)) ||
      phonesMatch(appointment.patientPhone, user.phone)
    );
  }
  if (user.role === "doctor") {
    return doctorOwnsProfile(user, appointment.doctorId);
  }
  return false;
}

// Wraps an async check so unexpected errors return 500 instead of crashing.
const guard = (label, fn) => async (req, res, next) => {
  try {
    return await fn(req, res, next);
  } catch (error) {
    console.error(`${label} ERROR:`, error.message);
    return deny(res, 500, "Unable to verify access right now.");
  }
};

const requireAdmin = guard("REQUIRE ADMIN", async (req, res, next) => {
  const user = await loadAuthUser(req);
  if (!isActiveAdmin(user)) return deny(res, 403, "Admin access required");
  return next();
});

// The :userId param (or body.userId) must be the signed-in user.
const requireSelfUserId = guard("REQUIRE SELF USER", async (req, res, next) => {
  const user = await loadAuthUser(req);
  if (!user) return deny(res, 401, "Authentication required");
  const requested = String(req.params.userId || req.body?.userId || "").trim();
  if (isActiveAdmin(user) || (requested && requested === String(user._id))) {
    return next();
  }
  return deny(res, 403, "You can only manage your own account data.");
});

// The named phone param must belong to the signed-in user.
const requireSelfPhoneParam = (paramName) =>
  guard("REQUIRE SELF PHONE", async (req, res, next) => {
    const user = await loadAuthUser(req);
    if (!user) return deny(res, 401, "Authentication required");
    if (isActiveAdmin(user) || phonesMatch(req.params[paramName], user.phone)) {
      return next();
    }
    return deny(res, 403, "You can only view your own records.");
  });

const requireAppointmentParticipant = (paramName = "id") =>
  guard("APPOINTMENT ACCESS", async (req, res, next) => {
    const user = await loadAuthUser(req);
    if (!user) return deny(res, 401, "Authentication required");
    const id = String(req.params[paramName] || "");
    if (!isObjectId(id)) return deny(res, 400, "Invalid appointment ID");
    const appointment = await Appointment.findById(id)
      .select("_id patientId patientPhone doctorId")
      .lean();
    if (!appointment) return deny(res, 404, "Appointment not found");
    if (!(await canAccessAppointment(user, appointment))) {
      return deny(res, 403, "You are not a participant in this appointment.");
    }
    req.accessAppointment = appointment;
    return next();
  });

// Only the doctor who owns the appointment (or an admin) may act.
const requireAppointmentDoctor = (paramName = "id") =>
  guard("APPOINTMENT DOCTOR ACCESS", async (req, res, next) => {
    const user = await loadAuthUser(req);
    if (!user) return deny(res, 401, "Authentication required");
    const id = String(req.params[paramName] || "");
    if (!isObjectId(id)) return deny(res, 400, "Invalid appointment ID");
    const appointment = await Appointment.findById(id).select("_id doctorId").lean();
    if (!appointment) return deny(res, 404, "Appointment not found");
    if (isActiveAdmin(user) || (await doctorOwnsProfile(user, appointment.doctorId))) {
      return next();
    }
    return deny(res, 403, "Only the appointment's doctor can do this.");
  });

// Only the patient who owns the appointment may act.
const requireAppointmentPatient = (paramName = "id") =>
  guard("APPOINTMENT PATIENT ACCESS", async (req, res, next) => {
    const user = await loadAuthUser(req);
    if (!user) return deny(res, 401, "Authentication required");
    const id = String(req.params[paramName] || "");
    if (!isObjectId(id)) return deny(res, 400, "Invalid appointment ID");
    const appointment = await Appointment.findById(id)
      .select("_id patientId patientPhone")
      .lean();
    if (!appointment) return deny(res, 404, "Appointment not found");
    if (user.role === "patient" && (await canAccessAppointment(user, appointment))) {
      return next();
    }
    return deny(res, 403, "Only the appointment's patient can do this.");
  });

// Lab routes acting on /:id must target an order of the signed-in lab.
const requireLabOrderOwner = (paramName = "id") =>
  guard("LAB ORDER OWNERSHIP", async (req, res, next) => {
    const user = await loadAuthUser(req);
    if (!user) return deny(res, 401, "Authentication required");
    const id = String(req.params[paramName] || "");
    if (!isObjectId(id)) return deny(res, 400, "Invalid lab booking ID.");
    const [lab, order] = await Promise.all([
      findOwnedLab(user),
      LabOrder.findById(id).select("_id labId").lean(),
    ]);
    if (!order) return deny(res, 404, "Lab booking not found.");
    if (!lab) return deny(res, 403, "A laboratory profile is not linked to this account.");
    if (String(order.labId) !== String(lab._id)) {
      return deny(res, 403, "This booking does not belong to your laboratory.");
    }
    return next();
  });

// Pharmacy routes acting on /:id must target an order of the signed-in pharmacy.
const requirePharmacyOrderOwner = (paramName = "id") =>
  guard("PHARMACY ORDER OWNERSHIP", async (req, res, next) => {
    const user = await loadAuthUser(req);
    if (!user) return deny(res, 401, "Authentication required");
    const id = String(req.params[paramName] || "");
    if (!isObjectId(id)) return deny(res, 400, "Invalid order ID.");
    const order = await Order.findById(id).select("_id pharmacyId").lean();
    if (!order) return deny(res, 404, "Order not found.");
    if (!(await pharmacyOwnsOrder(user, order.pharmacyId))) {
      return deny(res, 403, "This order does not belong to your pharmacy.");
    }
    return next();
  });

// Patient-facing medicine-order reads (e.g. delivery OTP).
const requireOrderPatient = (paramName = "id") =>
  guard("ORDER PATIENT ACCESS", async (req, res, next) => {
    const user = await loadAuthUser(req);
    if (!user) return deny(res, 401, "Authentication required");
    const id = String(req.params[paramName] || "");
    if (!isObjectId(id)) return deny(res, 400, "Invalid order ID.");
    const order = await Order.findById(id).select("_id patientPhone").lean();
    if (!order) return deny(res, 404, "Order not found.");
    if (user.role === "patient" && phonesMatch(order.patientPhone, user.phone)) {
      return next();
    }
    return deny(res, 403, "You are not authorized to view this order.");
  });

// Prescription save: the appointment must belong to the signed-in doctor.
const requirePrescriptionSaveDoctor = guard("PRESCRIPTION SAVE ACCESS", async (req, res, next) => {
  const user = await loadAuthUser(req);
  if (!user) return deny(res, 401, "Authentication required");
  const appointmentId = String(req.body?.appointmentId || "").trim();
  if (!isObjectId(appointmentId)) {
    return deny(res, 400, "A valid appointment is required to save a prescription.");
  }
  const appointment = await Appointment.findById(appointmentId).select("_id doctorId").lean();
  if (!appointment) return deny(res, 404, "Appointment not found");
  if (!(await doctorOwnsProfile(user, appointment.doctorId))) {
    return deny(res, 403, "Only the appointment's doctor can write this prescription.");
  }
  return next();
});

const loadPrescription = async (id) =>
  isObjectId(id)
    ? Prescription.findById(id).select("_id doctorId patientId patientPhone").lean()
    : null;

// Prescription PDF: the patient, the prescribing doctor, or an admin.
const requirePrescriptionReader = (paramName = "id") =>
  guard("PRESCRIPTION READ ACCESS", async (req, res, next) => {
    const user = await loadAuthUser(req);
    if (!user) return deny(res, 401, "Authentication required");
    const prescription = await loadPrescription(String(req.params[paramName] || ""));
    if (!prescription) return deny(res, 404, "Prescription not found");
    const allowed =
      isActiveAdmin(user) ||
      (user.role === "patient" &&
        (phonesMatch(prescription.patientPhone, user.phone) ||
          phonesMatch(prescription.patientId, user.phone))) ||
      (await doctorOwnsProfile(user, prescription.doctorId));
    if (!allowed) return deny(res, 403, "You are not authorized to view this prescription.");
    return next();
  });

// Prescription send: only the prescribing doctor.
const requirePrescriptionDoctor = (paramName = "id") =>
  guard("PRESCRIPTION DOCTOR ACCESS", async (req, res, next) => {
    const user = await loadAuthUser(req);
    if (!user) return deny(res, 401, "Authentication required");
    const prescription = await loadPrescription(String(req.params[paramName] || ""));
    if (!prescription) return deny(res, 404, "Prescription not found");
    if (!(await doctorOwnsProfile(user, prescription.doctorId))) {
      return deny(res, 403, "Only the prescribing doctor can do this.");
    }
    return next();
  });

module.exports = {
  phoneKey,
  phonesMatch,
  loadAuthUser,
  canAccessAppointment,
  findOwnedLab,
  requireAdmin,
  requireSelfUserId,
  requireSelfPhoneParam,
  requireAppointmentParticipant,
  requireAppointmentDoctor,
  requireAppointmentPatient,
  requireLabOrderOwner,
  requirePharmacyOrderOwner,
  requireOrderPatient,
  requirePrescriptionSaveDoctor,
  requirePrescriptionReader,
  requirePrescriptionDoctor,
};
