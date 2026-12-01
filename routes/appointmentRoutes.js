const express = require("express");
const authMiddleware = require("../middleware/authMiddleware");
const {
  requireAdmin,
  requireSelfPhoneParam,
  requireAppointmentParticipant,
  requireAppointmentDoctor,
  requireAppointmentPatient,
} = require("../middleware/accessControl");

const router =
  express.Router();

// ============================================================
// CONTROLLERS
// ============================================================

const {
  bookAppointment,
  getAvailableSlots,
  getAppointments,
  getDoctorAppointments,
  getDoctorAppointmentReportFile,
  getPatientAppointments,
  getAppointmentById,
  updateAppointmentStatus,
  updatePaymentStatus,
  collectHospitalVisitPayment,
  deleteAppointment,
  startConsultation,
  joinConsultation,
  checkReadyConsultation,
  completeConsultation,
  generateAgoraToken,
  proposeReschedule,
  respondToReschedule,
} = require("../controllers/appointmentController");

// ============================================================
// AGORA VIDEO TOKEN
// ============================================================

router.post(
  "/agora-token",
  authMiddleware,
  generateAgoraToken
);

// ============================================================
// UPLOAD MIDDLEWARE
// ============================================================

const upload =
  require("../middleware/upload");

// ============================================================
// BOOK APPOINTMENT
// POST
// /api/appointments/book
// ============================================================

router.post(
  "/book",

  upload.array("reports"),

  bookAppointment
);

// ============================================================
// GET ALL APPOINTMENTS
// GET
// /api/appointments/all
// ============================================================

router.get(
  "/all",
  authMiddleware,
  requireAdmin,

  getAppointments
);

// ============================================================
// GET AVAILABLE SLOTS
// GET
// /api/appointments/available-slots/:doctorId/:date
//
// IMPORTANT:
// This route MUST come before /:id
// ============================================================

router.get(
  "/available-slots/:doctorId/:date",

  getAvailableSlots
);

// ============================================================
// GET DOCTOR APPOINTMENTS
// GET
// /api/appointments/doctor/:doctorId
// ============================================================

router.get(
  "/doctor/:doctorId",
  authMiddleware,
  getDoctorAppointments
);

// The report ID must belong to the appointment, and the authenticated
// approved doctor must own that appointment's doctor profile.
router.get(
  "/:appointmentId/reports/:reportId/file",
  authMiddleware,
  getDoctorAppointmentReportFile
);

// ============================================================
// GET PATIENT APPOINTMENTS
// GET
// /api/appointments/patient/:patientPhone
// ============================================================

router.get(
  "/patient/:patientPhone",
  authMiddleware,
  getPatientAppointments
);

// ============================================================
// CHECK READY VIDEO CONSULTATION
// GET
// /api/appointments/ready/:patientPhone
// ============================================================

router.get(
  "/ready/:patientPhone",
  authMiddleware,
  requireSelfPhoneParam("patientPhone"),

  checkReadyConsultation
);

// ============================================================
// UPDATE APPOINTMENT STATUS
// PUT
// /api/appointments/status/:id
// ============================================================

router.put(
  "/status/:id",
  authMiddleware,
  updateAppointmentStatus
);

// ============================================================
// UPDATE PAYMENT STATUS
// PUT
// /api/appointments/payment/:id
// ============================================================

router.post(
  "/payment/collect-at-hospital/:id",
  authMiddleware,
  collectHospitalVisitPayment
);

router.put(
  "/payment/:id",
  authMiddleware,
  requireAdmin,

  updatePaymentStatus
);

// ============================================================
// START VIDEO CONSULTATION
// PUT
// /api/appointments/start-consultation/:id
// ============================================================

router.put(
  "/start-consultation/:id",
  authMiddleware,
  requireAppointmentDoctor("id"),

  startConsultation
);

// ============================================================
// JOIN VIDEO CONSULTATION
// PUT
// /api/appointments/join/:id
// ============================================================

router.put(
  "/join/:id",
  authMiddleware,
  requireAppointmentParticipant("id"),

  joinConsultation
);

// ============================================================
// COMPLETE VIDEO CONSULTATION
// PUT
// /api/appointments/complete/:id
// ============================================================

router.put(
  "/complete/:id",
  authMiddleware,
  completeConsultation
);

// ============================================================
// DOCTOR PROPOSES A NEW APPOINTMENT TIME
// PUT /api/appointments/:id/propose-reschedule
// ============================================================

router.put(
  "/:id/propose-reschedule",
  authMiddleware,
  requireAppointmentDoctor("id"),
  proposeReschedule
);

// ============================================================
// PATIENT RESPONDS TO A RESCHEDULE PROPOSAL
// PUT /api/appointments/:id/respond-reschedule
// ============================================================

router.put(
  "/:id/respond-reschedule",
  authMiddleware,
  requireAppointmentPatient("id"),
  respondToReschedule
);
// ============================================================
// DELETE APPOINTMENT
// DELETE
// /api/appointments/:id
// ============================================================

router.delete(
  "/:id",
  authMiddleware,
  requireAdmin,

  deleteAppointment
);

// ============================================================
// GET SINGLE APPOINTMENT
// GET
// /api/appointments/:id
//
// Keep this AFTER all specific routes.
// ============================================================

router.get(
  "/:id",
  authMiddleware,
  requireAppointmentParticipant("id"),

  getAppointmentById
);

// ============================================================
// EXPORT
// ============================================================

module.exports = router;
