console.log("✅ prescriptionRoutes.js loaded");

const express = require("express");
const authMiddleware = require("../middleware/authMiddleware");
const { notifyOnSuccess, prescriptionSent } = require("../middleware/notifyOnSuccess");
const verificationMiddleware = require("../middleware/verificationMiddleware");
const {
  requireSelfPhoneParam,
  requirePrescriptionSaveDoctor,
  requirePrescriptionReader,
  requirePrescriptionDoctor,
} = require("../middleware/accessControl");
const {
  listDoctorPrescriptionTemplates,
  createDoctorPrescriptionTemplate,
  updateDoctorPrescriptionTemplate,
  deleteDoctorPrescriptionTemplate,
} = require("../controllers/doctorPrescriptionTemplateController");

const {
  savePrescription,
  getPatientPrescriptions,
  downloadPrescription,
  sendPrescription,
} = require("../controllers/prescriptionController");

const router = express.Router();
const approvedDoctor = verificationMiddleware(["doctor"]);

router.get("/", (req, res) => {
  res.send("Prescription Root Working");
});

router.get("/test", (req, res) => {
  res.json({
    success: true,
    message: "Prescription Test Working",
  });
});

router.get(
  "/templates",
  authMiddleware,
  approvedDoctor,
  listDoctorPrescriptionTemplates,
);

router.post(
  "/templates",
  authMiddleware,
  approvedDoctor,
  createDoctorPrescriptionTemplate,
);

router.put(
  "/templates/:templateId",
  authMiddleware,
  approvedDoctor,
  updateDoctorPrescriptionTemplate,
);

router.delete(
  "/templates/:templateId",
  authMiddleware,
  approvedDoctor,
  deleteDoctorPrescriptionTemplate,
);

router.post("/save",
  authMiddleware,
  approvedDoctor,
  requirePrescriptionSaveDoctor, savePrescription);

router.get(
  "/patient/:patientId",
  authMiddleware,
  requireSelfPhoneParam("patientId"),
  getPatientPrescriptions
);

router.get(
  "/pdf/:id",
  authMiddleware,
  requirePrescriptionReader("id"),
  downloadPrescription
);

router.put(
  "/send/:id",
  authMiddleware,
  approvedDoctor,
  requirePrescriptionDoctor("id"),
  notifyOnSuccess(prescriptionSent),
  sendPrescription
);

module.exports = router;
