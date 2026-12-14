const Appointment = require("../models/Appointment");
const LabOrder = require("../models/labOrder");
const Order = require("../models/orderModel");
const { earningsConfig, settle, round2 } = require("../utils/platformEarnings");

const TIME_ZONE = "Asia/Kolkata";
const DAY_MS = 24 * 60 * 60 * 1000;
const IST_OFFSET_MS = 330 * 60 * 1000;
// Payment method each model uses when a record has none saved.
const DEFAULT_PAYMENT_METHOD = { doctor: "ONLINE", medicine: "COD", laboratory: "ONLINE" };

const getDateRange = (period, now = new Date()) => {
  const dayCount = { today: 1, "7d": 7, "30d": 30 }[period];
  if (!dayCount) return null;

  // Build the beginning of the current calendar day in the dashboard's
  // configured timezone, then include the selected number of calendar days.
  const localNow = new Date(now.getTime() + IST_OFFSET_MS);
  const localMidnightUtc = Date.UTC(
    localNow.getUTCFullYear(),
    localNow.getUTCMonth(),
    localNow.getUTCDate()
  );
  const end = localMidnightUtc - IST_OFFSET_MS + DAY_MS;
  const start = end - dayCount * DAY_MS;
  return { start: new Date(start), end: new Date(Math.min(end, now.getTime() + 1)) };
};

const amountOf = (value) => {
  const amount = Number(value);
  return Number.isFinite(amount) && amount > 0 ? amount : 0;
};

const normalized = (value) => String(value ?? "").trim().toLowerCase();

const isPaidOrCollected = (record, service) => {
  const state = normalized(record.paymentStatus);
  if (["paid", "success", "collected"].includes(state)) return true;
  if (service === "medicine" && record.cashCollected === true) return true;
  return false;
};

const providerDetails = (record, service) => {
  if (service === "doctor") {
    return {
      id: String(record.doctorId ?? "").trim(),
      name: String(record.doctorName ?? "").trim(),
    };
  }
  if (service === "laboratory") {
    return {
      id: String(record.labId ?? "").trim(),
      name: String(record.labName ?? "").trim(),
    };
  }
  return {
    id: String(record.pharmacyId ?? "").trim(),
    name: String(record.pharmacyName ?? "").trim(),
  };
};

// Split each paid record with the business-plan rules (utils/platformEarnings):
// what HealthHome keeps, the Razorpay fee, what is paid out to the provider,
// and commission owed by providers who collected cash (COD / at hospital).
const settleRecord = (record, service, gross, config) => {
  const savedFee = Number(record.platformFee);
  const savedPayable = Number(record.providerAmount);
  const paymentMethod = record.paymentMethod || DEFAULT_PAYMENT_METHOD[service];
  const commissionBase = service === "medicine"
    ? (amountOf(record.subtotal) || Math.max(0, gross - amountOf(record.deliveryFee)))
    : gross;
  const split = settle({
    service,
    gross,
    paymentMethod,
    consultationType: record.consultationType,
    commissionBase,
  }, config);
  // A breakdown saved on the record when it was paid takes priority.
  if (Number.isFinite(savedFee) && savedFee > 0 && Number.isFinite(savedPayable) && savedPayable >= 0) {
    return { ...split, platformFee: round2(savedFee), providerPayable: round2(savedPayable) };
  }
  return split;
};

const summarizeService = (records, service, config = earningsConfig()) => {
  const providers = new Map();
  let paidCount = 0;
  const sums = {
    grossCollected: 0,
    platformFee: 0,
    gatewayFees: 0,
    providerPayable: 0,
    commissionOwed: 0,
    platformNet: 0,
    onlineCollected: 0,
    cashWithProviders: 0,
  };

  for (const record of records) {
    const paid = isPaidOrCollected(record, service);
    const amount = paid
      ? amountOf(service === "doctor" ? record.fees : record.totalAmount)
      : 0;

    const { id, name } = providerDetails(record, service);
    const providerKey = id || name || "unknown";
    const provider = providers.get(providerKey) ?? {
      providerId: id,
      providerName: name || (id ? `Provider ${id}` : "Provider"),
      bookingCount: 0,
      paidCount: 0,
      providerPayableEstimate: 0,
      commissionOwedEstimate: 0,
    };
    provider.bookingCount += 1;

    if (paid) {
      paidCount += 1;
      provider.paidCount += 1;
      const split = settleRecord(record, service, amount, config);
      sums.grossCollected += amount;
      sums.platformFee += split.platformFee;
      sums.gatewayFees += split.gatewayFee;
      sums.providerPayable += split.providerPayable;
      sums.commissionOwed += split.commissionOwedByProvider;
      sums.platformNet += split.platformNet;
      if (split.online) sums.onlineCollected += amount;
      else sums.cashWithProviders += amount;
      provider.providerPayableEstimate += split.providerPayable;
      provider.commissionOwedEstimate += split.commissionOwedByProvider;
    }
    providers.set(providerKey, provider);
  }

  return {
    totalCount: records.length,
    paidCount,
    grossCollected: round2(sums.grossCollected),
    onlineCollected: round2(sums.onlineCollected),
    cashWithProviders: round2(sums.cashWithProviders),
    platformFeeEstimate: round2(sums.platformFee),
    gatewayFeesEstimate: round2(sums.gatewayFees),
    providerPayableEstimate: round2(sums.providerPayable),
    commissionOwedEstimate: round2(sums.commissionOwed),
    platformNetEstimate: round2(sums.platformNet),
    providers: [...providers.values()]
      .map((provider) => ({
        ...provider,
        providerPayableEstimate: round2(provider.providerPayableEstimate),
        commissionOwedEstimate: round2(provider.commissionOwedEstimate),
      }))
      .sort((left, right) => right.bookingCount - left.bookingCount ||
        left.providerName.localeCompare(right.providerName)),
  };
};

const getAdminAnalytics = async (req, res) => {
  try {
    const period = String(req.query.period ?? "today").trim().toLowerCase();
    const range = getDateRange(period);
    if (!range) {
      return res.status(400).json({
        success: false,
        message: "period must be one of today, 7d, or 30d.",
      });
    }

    const filter = { createdAt: { $gte: range.start, $lt: range.end } };
    const [appointments, medicineOrders, labOrders] = await Promise.all([
      Appointment.find(filter)
        .select("doctorId doctorName fees paymentStatus paymentMethod consultationType providerAmount platformFee createdAt")
        .lean(),
      Order.find(filter)
        .select("pharmacyId pharmacyName totalAmount subtotal deliveryFee paymentStatus paymentMethod cashCollected providerAmount platformFee createdAt")
        .lean(),
      LabOrder.find(filter)
        .select("labId labName totalAmount paymentStatus paymentMethod providerAmount platformFee createdAt")
        .lean(),
    ]);

    const config = earningsConfig();
    const services = {
      doctor: summarizeService(appointments, "doctor", config),
      medicine: summarizeService(medicineOrders, "medicine", config),
      laboratory: summarizeService(labOrders, "laboratory", config),
    };
    const sumOf = (key) => round2(Object.values(services).reduce((sum, service) => sum + service[key], 0));
    const totals = {
      totalServiceRecords: Object.values(services).reduce((sum, service) => sum + service.totalCount, 0),
      paidServiceRecords: Object.values(services).reduce((sum, service) => sum + service.paidCount, 0),
      grossCollected: sumOf("grossCollected"),
      onlineCollected: sumOf("onlineCollected"),
      cashWithProviders: sumOf("cashWithProviders"),
      platformFeeEstimate: sumOf("platformFeeEstimate"),
      gatewayFeesEstimate: sumOf("gatewayFeesEstimate"),
      providerPayableEstimate: sumOf("providerPayableEstimate"),
      commissionOwedEstimate: sumOf("commissionOwedEstimate"),
      platformNetEstimate: sumOf("platformNetEstimate"),
    };

    return res.status(200).json({
      success: true,
      period,
      timezone: TIME_ZONE,
      range: { start: range.start, end: range.end },
      feePercentage: config.orderCommissionPercent,
      earningsRules: config,
      totals,
      services,
    });
  } catch (error) {
    console.error("ADMIN ANALYTICS ERROR:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to load business analytics.",
    });
  }
};

module.exports = { getAdminAnalytics, getDateRange, summarizeService };
