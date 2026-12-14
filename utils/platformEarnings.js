// HealthHome earnings rules (business plan, Dec 2026). Every number can be
// changed with an environment variable on the server, without a code change.
//
//   VIDEO_PLATFORM_FEE               Rs kept per video consultation (lever 7)  default 30
//   ORDER_COMMISSION_PERCENT         % kept on lab and pharmacy orders          default 10
//   GATEWAY_FEE_PERCENT              Razorpay fee incl. GST (lever 4)           default 2.36
//   DEDUCT_GATEWAY_FEE_FROM_PROVIDER take the Razorpay fee from the doctor's,
//                                    lab's or pharmacy's payout (lever 1)      default true
//
// Hospital visits and delivery fees earn nothing. Commission is taken on the
// medicine or test value only, never on the delivery fee.

const nonNegative = (value, fallback) => {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : fallback;
};

const round2 = (value) => Math.round((Number(value) || 0) * 100) / 100;

const earningsConfig = () => ({
  videoConsultationFee: nonNegative(process.env.VIDEO_PLATFORM_FEE, 30),
  orderCommissionPercent: Math.min(100, nonNegative(process.env.ORDER_COMMISSION_PERCENT, 10)),
  gatewayFeePercent: Math.min(100, nonNegative(process.env.GATEWAY_FEE_PERCENT, 2.36)),
  deductGatewayFeeFromProvider:
    String(process.env.DEDUCT_GATEWAY_FEE_FROM_PROVIDER ?? "true").trim().toLowerCase() !== "false",
});

const isOnlinePayment = (method) => String(method ?? "").trim().toUpperCase() === "ONLINE";

const isVideoConsultation = (type) =>
  String(type ?? "").trim().toLowerCase() === "video consultation";

/**
 * Split one paid booking or order.
 *
 * service: "doctor" | "medicine" | "laboratory"
 * gross: what the patient paid for this record (Rs)
 * paymentMethod: "ONLINE" means the money came through Razorpay to HealthHome;
 *   anything else (COD, AT_HOSPITAL) means the provider holds the cash.
 * commissionBase: value commission is charged on (medicine/test value without
 *   delivery fee). Defaults to gross.
 */
function settle({ service, gross, paymentMethod, consultationType, commissionBase }, config = earningsConfig()) {
  const amount = Math.max(0, Number(gross) || 0);
  const online = isOnlinePayment(paymentMethod);

  let platformFee = 0;
  if (service === "doctor") {
    platformFee = isVideoConsultation(consultationType)
      ? Math.min(config.videoConsultationFee, amount)
      : 0;
  } else {
    const base = Math.max(0, Math.min(amount, Number(commissionBase ?? amount) || 0));
    platformFee = (base * config.orderCommissionPercent) / 100;
  }

  const gatewayFee = online ? (amount * config.gatewayFeePercent) / 100 : 0;
  const gatewayFeeFromProvider = config.deductGatewayFeeFromProvider ? gatewayFee : 0;

  // Online: HealthHome holds the money and pays the provider out.
  // Cash: the provider holds the money and owes HealthHome its fee.
  const providerPayable = online ? Math.max(0, amount - platformFee - gatewayFeeFromProvider) : 0;
  const commissionOwedByProvider = online ? 0 : platformFee;
  const platformNet = platformFee - (gatewayFee - gatewayFeeFromProvider);

  return {
    online,
    gross: round2(amount),
    platformFee: round2(platformFee),
    gatewayFee: round2(gatewayFee),
    gatewayFeeFromProvider: round2(gatewayFeeFromProvider),
    providerPayable: round2(providerPayable),
    providerKeepsCash: online ? 0 : round2(amount),
    commissionOwedByProvider: round2(commissionOwedByProvider),
    platformNet: round2(platformNet),
  };
}

module.exports = { earningsConfig, settle, isOnlinePayment, isVideoConsultation, round2 };
