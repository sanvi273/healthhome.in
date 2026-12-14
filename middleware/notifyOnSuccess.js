const mongoose = require("mongoose");
const User = require("../models/user");
const phoneKey = (value) => String(value ?? "").replace(/\D/g, "").slice(-10);
const { sendNotificationToUser } = require("../services/callPushService");

// Sends a push notification after an endpoint succeeds, without changing the
// endpoint itself. `build(req, body)` returns { role, phone | userId, title,
// body, data } or null. Delivery runs after the response and never affects it.
async function recipientIds({ role, phone, userId }) {
  if (userId && mongoose.Types.ObjectId.isValid(String(userId))) return [String(userId)];
  const key = phoneKey(phone);
  if (!key || key.length < 10 || !role) return [];
  const users = await User.find({
    role,
    phone: { $in: [key, `91${key}`, `+91${key}`, `0${key}`] },
  }).select("_id").lean();
  return users.map((user) => String(user._id));
}

async function deliver(notification) {
  if (!notification || !notification.title) return;
  const ids = await recipientIds(notification);
  await Promise.all(
    ids.map((id) =>
      sendNotificationToUser(id, notification).catch((error) => {
        console.error("APP NOTIFICATION FAILED", error.code || error.message);
      }),
    ),
  );
}

const notifyOnSuccess = (build) => (req, res, next) => {
  const originalJson = res.json.bind(res);
  res.json = (body) => {
    if (res.statusCode < 300 && body && body.success !== false) {
      setImmediate(() => {
        Promise.resolve()
          .then(() => build(req, body))
          .then(deliver)
          .catch((error) => console.error("APP NOTIFICATION FAILED", error.message));
      });
    }
    return originalJson(body);
  };
  next();
};

const shortId = (order) => String(order?._id || order?.id || "").slice(-6).toUpperCase();

// ----- Notification builders -------------------------------------------------

const medicineOrderStatus = (_req, body) => {
  const order = body.order;
  if (!order?.patientPhone) return null;
  return {
    role: "patient",
    phone: order.patientPhone,
    title: "Medicine order update",
    body: `Your order #${shortId(order)} is now ${order.status || "updated"}.`,
    data: { screen: "orders", orderId: order._id || order.id },
  };
};

const prescriptionOrderPriced = (_req, body) => {
  const order = body.order;
  if (!order?.patientPhone) return null;
  return {
    role: "patient",
    phone: order.patientPhone,
    title: "Your prescription order is ready",
    body: `The pharmacy has prepared order #${shortId(order)}. Open HealthHome to review it.`,
    data: { screen: "orders", orderId: order._id || order.id },
  };
};

const labOrderStatus = (_req, body) => {
  const order = body.order;
  if (!order?.patientPhone) return null;
  return {
    role: "patient",
    phone: order.patientPhone,
    title: "Lab booking update",
    body: `Your lab booking #${shortId(order)} is now ${order.status || "updated"}.`,
    data: { screen: "lab_orders", orderId: order._id || order.id },
  };
};

const prescriptionSent = (_req, body) => {
  const prescription = body.prescription;
  if (!prescription?.patientPhone) return null;
  return {
    role: "patient",
    phone: prescription.patientPhone,
    title: "New prescription",
    body: `${prescription.doctorName ? `Dr. ${prescription.doctorName}` : "Your doctor"} has sent your prescription.`,
    data: { screen: "prescriptions", prescriptionId: prescription._id },
  };
};

module.exports = {
  notifyOnSuccess,
  medicineOrderStatus,
  prescriptionOrderPriced,
  labOrderStatus,
  prescriptionSent,
};
