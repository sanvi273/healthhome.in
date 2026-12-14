const { test } = require("node:test");
const assert = require("node:assert/strict");
const { settle, earningsConfig } = require("../utils/platformEarnings");

const defaults = {
  videoConsultationFee: 30,
  orderCommissionPercent: 10,
  gatewayFeePercent: 2.36,
  deductGatewayFeeFromProvider: true,
};

test("defaults follow the business plan levers", () => {
  for (const key of ["VIDEO_PLATFORM_FEE", "ORDER_COMMISSION_PERCENT", "GATEWAY_FEE_PERCENT", "DEDUCT_GATEWAY_FEE_FROM_PROVIDER"]) {
    delete process.env[key];
  }
  assert.deepEqual(earningsConfig(), defaults);
});

test("video consultation: Rs30 kept, Razorpay fee taken from the doctor (levers 1 and 7)", () => {
  const split = settle({ service: "doctor", gross: 500, paymentMethod: "ONLINE", consultationType: "Video Consultation" }, defaults);
  assert.equal(split.platformFee, 30);
  assert.equal(split.gatewayFee, 11.8);
  assert.equal(split.providerPayable, 458.2);
  assert.equal(split.platformNet, 30);
});

test("hospital visit earns nothing and the doctor keeps the cash", () => {
  const split = settle({ service: "doctor", gross: 500, paymentMethod: "AT_HOSPITAL", consultationType: "Hospital Visit" }, defaults);
  assert.equal(split.platformFee, 0);
  assert.equal(split.providerKeepsCash, 500);
  assert.equal(split.commissionOwedByProvider, 0);
});

test("pharmacy commission excludes the delivery fee", () => {
  const split = settle({ service: "medicine", gross: 640, paymentMethod: "ONLINE", commissionBase: 600 }, defaults);
  assert.equal(split.platformFee, 60);
  assert.equal(split.providerPayable, 564.9);
});

test("cash on delivery: provider owes the commission", () => {
  const split = settle({ service: "medicine", gross: 640, paymentMethod: "COD", commissionBase: 600 }, defaults);
  assert.equal(split.providerPayable, 0);
  assert.equal(split.commissionOwedByProvider, 60);
  assert.equal(split.gatewayFee, 0);
});

test("gateway rate is configurable and can be absorbed by HealthHome (lever 4)", () => {
  const split = settle(
    { service: "laboratory", gross: 800, paymentMethod: "ONLINE" },
    { ...defaults, gatewayFeePercent: 1.5, deductGatewayFeeFromProvider: false },
  );
  assert.equal(split.gatewayFee, 12);
  assert.equal(split.providerPayable, 720);
  assert.equal(split.platformNet, 68);
});
