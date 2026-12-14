console.log("THIS IS MY REAL SERVER");

const express = require("express");
const mongoose = require("mongoose");
const cors = require("cors");
require("dotenv").config();

// ============================================================
// IMPORT ROUTES
// ============================================================

const authRoutes = require("./routes/authRoutes");
const accountRoutes = require("./routes/accountRoutes");
const doctorRoutes = require("./routes/doctorRoutes");
const labRoutes = require("./routes/labRoutes");
const pharmacyRoutes = require("./routes/pharmacyRoutes");
const appointmentRoutes = require("./routes/appointmentRoutes");
const addressRoutes = require("./routes/addressRoutes");
const profileRoutes = require("./routes/profileRoutes");
const medicineRoutes = require("./routes/medicineRoutes");
const orderRoutes = require("./routes/orderRoutes");
const cartRoutes = require("./routes/cartRoutes");
const labTestCartRoutes = require("./routes/labTestCartRoutes");
const labOrderRoutes = require("./routes/labOrderRoutes");
const sampleCollectorRoutes = require("./routes/sampleCollectorRoutes");
const prescriptionRoutes = require("./routes/prescriptionRoutes");
const paymentRoutes = require("./routes/paymentRoutes");
const verificationRoutes = require("./routes/verificationRoutes");
const adminRoutes = require("./routes/adminRoutes");
const videoCallRoutes = require("./routes/videoCallRoutes");
const reconsultationRoutes = require("./routes/reconsultationRoutes");
const termsRoutes = require("./routes/termsRoutes");
const ratingRoutes = require("./routes/ratingRoutes");
const VideoCallSession = require("./models/VideoCallSession");
const { cachePublicList, clearOnWrite } = require("./middleware/publicListCache");

// ============================================================
// APP
// ============================================================

const app = express();

// ============================================================
// CORS
// ============================================================

app.use(cors());

// Compress JSON responses (faster loading on mobile data).
app.use("/api", require("./middleware/gzipJson"));

// ============================================================
// RAZORPAY WEBHOOK RAW BODY
// ============================================================
//
// IMPORTANT:
//
// Razorpay webhook signature verification needs the ORIGINAL
// raw request body.
//
// Therefore this MUST be registered before express.json().
//
// URL:
// POST /api/payment/webhook
//
// ============================================================

app.use(
  "/api/payment/webhook",
  express.raw({
    type: "application/json",
  })
);

// ============================================================
// NORMAL BODY PARSERS
// ============================================================

app.use(express.json());

app.use(
  express.urlencoded({
    extended: true,
  })
);

// ============================================================
// PUBLIC LIST CACHE
// ============================================================
// Doctor/lab/pharmacy/medicine/test lists are the same for everyone and
// need several database round trips. Serve repeats from memory for up to
// 30 seconds; any successful change through the API clears the cache.

app.use("/api", clearOnWrite);
app.use(
  [
    "/api/doctors/all",
    "/api/labs/all",
    "/api/labs/tests/all",
    "/api/pharmacies/all",
    "/api/medicines/all",
  ],
  cachePublicList
);

// ============================================================
// AUTH ROUTES
// ============================================================

app.use(
  "/api/auth",
  authRoutes
);

app.use("/api/terms", termsRoutes);
app.use("/api/ratings", ratingRoutes);

// ============================================================
// DOCTOR ROUTES
// ============================================================

app.use(
  "/api/doctors",
  doctorRoutes
);

// ============================================================
// LAB ROUTES
// ============================================================

app.use(
  "/api/labs",
  labRoutes
);


// ============================================================
// PHARMACY ROUTES
// ============================================================

app.use(
  "/api/pharmacies",
  pharmacyRoutes
);

console.log("Pharmacy Routes Loaded Successfully");


// ============================================================
// APPOINTMENT ROUTES
// ============================================================

app.use(
  "/api/appointments",
  appointmentRoutes
);

app.use("/api/video-calls", videoCallRoutes);
app.use("/api/reconsultations", reconsultationRoutes);

// ============================================================
// ADDRESS ROUTES
// ============================================================

app.use(
  "/api/addresses",
  addressRoutes
);

// ============================================================
// PROFILE ROUTES
// ============================================================

app.use(
  "/api/profile",
  profileRoutes
);

// ============================================================
// ACCOUNT ROUTES
// ============================================================

app.use(
  "/api/account",
  accountRoutes
);

// ============================================================
// MEDICINE ROUTES
// ============================================================

app.use(
  "/api/medicines",
  medicineRoutes
);

// ============================================================
// ORDER ROUTES
// ============================================================

app.use(
  "/api/orders",
  orderRoutes
);

// ============================================================
// CART ROUTES
// ============================================================

app.use(
  "/api/cart",
  cartRoutes
);

app.use(
  "/api/lab-test-cart",
  labTestCartRoutes
);

console.log("Cart Routes Loaded Successfully");

// ============================================================
// LAB ORDER ROUTES
// ============================================================

app.use(
  "/api/lab-orders",
  labOrderRoutes
);

// ============================================================
// SAMPLE COLLECTOR ROUTES
// ============================================================

app.use(
  "/api/sample-collectors",
  sampleCollectorRoutes
);

// ============================================================
// PRESCRIPTION ROUTES
// ============================================================

console.log("Mounting prescription routes...");

app.use(
  "/api/prescriptions",
  prescriptionRoutes
);

console.log("Prescription routes mounted.");

// ============================================================
// PAYMENT ROUTES
// ============================================================

console.log("Mounting payment routes...");

app.use(
  "/api/payment",
  paymentRoutes
);

console.log("Payment routes mounted.");

// ============================================================
// VERIFICATION ROUTES
// ============================================================

app.use(
  "/api/verification",
  verificationRoutes
);

console.log("Verification routes mounted.");

// ============================================================
// ADMIN ROUTES
// ============================================================

app.use(
  "/api/admin",
  adminRoutes
);

console.log("Admin routes mounted.");


 // ============================================================
 // TEST ROUTES
 // ============================================================

 app.get("/", (req, res) => {
   res.send("HealthHome Backend Running");
 });

 app.get("/test-doctor-route", (req, res) => {
   res.json({
     success: true,
     message: "Updated server.js is deployed"
   });
 });


// ============================================================
// MONGODB
// ============================================================

mongoose
  .connect(process.env.MONGO_URL)
  .then(() => {
    console.log("✅ MongoDB Connected");
  })
  .catch((err) => {
    console.log("❌ MongoDB Error:", err);
  });

setInterval(async () => {
  if (mongoose.connection.readyState !== 1) return;
  const now = new Date();
  try {
    await VideoCallSession.updateMany({ status: "RINGING", expiresAt: { $lte: now } }, { $set: { status: "MISSED", endedAt: now }, $unset: { activeAppointmentId: 1 } });
    await VideoCallSession.updateMany({ status: { $in: ["ACCEPTED", "CONNECTED"] }, expiresAt: { $lte: now } }, { $set: { status: "ENDED", endedAt: now }, $unset: { activeAppointmentId: 1 } });
  } catch (error) {
    console.error("VIDEO CALL EXPIRY CHECK ERROR:", error.message);
  }
}, 15000).unref();

// ============================================================
// SERVER
// ============================================================

const PORT = process.env.PORT || 5000;

app.listen(
  PORT,
  "0.0.0.0",
  () => {
    console.log(
      `🚀 Server running on port ${PORT}`
    );
  }

  
);
