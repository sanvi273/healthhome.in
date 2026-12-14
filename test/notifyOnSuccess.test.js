const { test } = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");

const load = (sent, users) => {
  const mocks = {
    "../models/user": {
      find(query) {
        return { select: () => ({ lean: async () => users(query) }) };
      },
    },
    "../services/callPushService": {
      sendNotificationToUser: async (userId, notification) => { sent.push({ userId, notification }); },
    },
  };
  const original = Module._load;
  const path = require.resolve("../middleware/notifyOnSuccess");
  delete require.cache[path];
  Module._load = function (request, parent, isMain) {
    if (Object.hasOwn(mocks, request)) return mocks[request];
    return original.call(this, request, parent, isMain);
  };
  try {
    return require("../middleware/notifyOnSuccess");
  } finally {
    Module._load = original;
  }
};

const run = (middleware, statusCode, body) => new Promise((resolve) => {
  const res = { statusCode, json(value) { this.sent = value; return this; } };
  middleware({}, res, () => {
    const returned = res.json(body);
    setTimeout(() => resolve({ res, returned }), 30);
  });
});

test("patient is notified after an order status update succeeds", async () => {
  const sent = [];
  let lookedUp;
  const { notifyOnSuccess, medicineOrderStatus } = load(sent, (query) => {
    lookedUp = query;
    return [{ _id: "507f1f77bcf86cd799439011" }];
  });
  const body = { success: true, order: { _id: "abc123def456", patientPhone: "+91 98765 43210", status: "Dispatched" } };
  const { res } = await run(notifyOnSuccess(medicineOrderStatus), 200, body);
  assert.equal(res.sent, body, "response is unchanged");
  assert.equal(lookedUp.role, "patient");
  assert.ok(lookedUp.phone.$in.includes("9876543210"));
  assert.equal(sent.length, 1);
  assert.match(sent[0].notification.body, /Dispatched/);
});

test("no notification when the endpoint fails", async () => {
  const sent = [];
  const { notifyOnSuccess, medicineOrderStatus } = load(sent, () => [{ _id: "507f1f77bcf86cd799439011" }]);
  await run(notifyOnSuccess(medicineOrderStatus), 400, { success: false, message: "bad" });
  await run(notifyOnSuccess(medicineOrderStatus), 200, { success: false });
  assert.equal(sent.length, 0);
});
