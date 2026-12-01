const test = require("node:test");
const assert = require("node:assert/strict");

process.env.JWT_SECRET = "test-only-healthhome-secret";

const User = require("../models/user");
const Doctor = require("../models/doctor");
const Lab = require("../models/lab");
const Pharmacy = require("../models/pharmacy");
const Appointment = require("../models/Appointment");
const LabOrder = require("../models/labOrder");
const Order = require("../models/orderModel");
const access = require("../middleware/accessControl");
const labOrderController = require("../controllers/labOrderController");
const authController = require("../controllers/authController");

const ids = {
  patient: "64b000000000000000000001",
  otherPatient: "64b000000000000000000002",
  doctorUser: "64b000000000000000000003",
  labUser: "64b000000000000000000004",
  admin: "64b000000000000000000005",
  pharmacyUser: "64b000000000000000000006",
  doctorProfile: "64b0000000000000000000d1",
  otherDoctorProfile: "64b0000000000000000000d2",
  lab: "64b0000000000000000000a1",
  otherLab: "64b0000000000000000000a2",
  pharmacy: "64b0000000000000000000b1",
  appointment: "64b0000000000000000000c1",
  labOrder: "64b0000000000000000000e1",
  order: "64b0000000000000000000f1",
};

const users = {
  [ids.patient]: { _id: ids.patient, role: "patient", phone: "9876543210", accountStatus: "ACTIVE" },
  [ids.otherPatient]: { _id: ids.otherPatient, role: "patient", phone: "9123456780", accountStatus: "ACTIVE" },
  [ids.doctorUser]: { _id: ids.doctorUser, role: "doctor", phone: "9000000001", accountStatus: "ACTIVE" },
  [ids.labUser]: { _id: ids.labUser, role: "laboratory", phone: "9000000002", accountStatus: "ACTIVE" },
  [ids.admin]: { _id: ids.admin, role: "admin", phone: "9000000003", accountStatus: "ACTIVE" },
  [ids.pharmacyUser]: { _id: ids.pharmacyUser, role: "pharmacy", phone: "9000000004", accountStatus: "ACTIVE" },
};

// Chainable stand-in for Mongoose queries (.select().lean() / .sort()).
const query = (value) => ({
  select() { return this; },
  sort() { return this; },
  lean() { return Promise.resolve(value); },
  then(resolve, reject) { return Promise.resolve(value).then(resolve, reject); },
});

const originals = [];
function stub(model, name, fn) {
  originals.push([model, name, model[name]]);
  model[name] = fn;
}
test.afterEach(() => {
  while (originals.length) {
    const [model, name, fn] = originals.pop();
    model[name] = fn;
  }
});

function setUserLookup() {
  stub(User, "findById", (id) => query(users[String(id)] || null));
}

function run(middleware, req) {
  return new Promise((resolve) => {
    const res = {
      statusCode: 200,
      status(code) { this.statusCode = code; return this; },
      json(body) { this.body = body; resolve({ nextCalled: false, res: this }); return this; },
    };
    middleware(req, res, () => resolve({ nextCalled: true, res }));
  });
}

test("phonesMatch treats 10-digit, 91 and +91 forms as the same number", () => {
  assert.equal(access.phonesMatch("9876543210", "+91 98765 43210"), true);
  assert.equal(access.phonesMatch("919876543210", "9876543210"), true);
  assert.equal(access.phonesMatch("9876543210", "9123456780"), false);
  assert.equal(access.phonesMatch("", ""), false);
});

test("requireSelfUserId allows the owner and admins, rejects other users", async () => {
  setUserLookup();
  let result = await run(access.requireSelfUserId, { user: { id: ids.patient }, params: { userId: ids.patient }, body: {} });
  assert.equal(result.nextCalled, true);

  result = await run(access.requireSelfUserId, { user: { id: ids.patient }, params: { userId: ids.otherPatient }, body: {} });
  assert.equal(result.nextCalled, false);
  assert.equal(result.res.statusCode, 403);

  result = await run(access.requireSelfUserId, { user: { id: ids.patient }, params: {}, body: { userId: ids.otherPatient } });
  assert.equal(result.res.statusCode, 403);

  result = await run(access.requireSelfUserId, { user: { id: ids.admin }, params: { userId: ids.patient }, body: {} });
  assert.equal(result.nextCalled, true);
});

test("requireSelfPhoneParam only matches the signed-in user's phone", async () => {
  setUserLookup();
  const mw = access.requireSelfPhoneParam("phone");
  let result = await run(mw, { user: { id: ids.patient }, params: { phone: "+919876543210" } });
  assert.equal(result.nextCalled, true);
  result = await run(mw, { user: { id: ids.patient }, params: { phone: "9123456780" } });
  assert.equal(result.res.statusCode, 403);
});

test("requireAdmin rejects non-admin users", async () => {
  setUserLookup();
  let result = await run(access.requireAdmin, { user: { id: ids.patient } });
  assert.equal(result.res.statusCode, 403);
  result = await run(access.requireAdmin, { user: { id: ids.admin } });
  assert.equal(result.nextCalled, true);
});

test("requireLabOrderOwner blocks a laboratory acting on another lab's booking", async () => {
  setUserLookup();
  stub(Lab, "findOne", () => query({ _id: ids.lab }));
  let orderLabId = ids.otherLab;
  stub(LabOrder, "findById", () => query({ _id: ids.labOrder, labId: orderLabId }));

  const mw = access.requireLabOrderOwner("id");
  let result = await run(mw, { user: { id: ids.labUser }, params: { id: ids.labOrder } });
  assert.equal(result.res.statusCode, 403);

  orderLabId = ids.lab;
  result = await run(mw, { user: { id: ids.labUser }, params: { id: ids.labOrder } });
  assert.equal(result.nextCalled, true);
});

test("requirePharmacyOrderOwner blocks a pharmacy acting on another pharmacy's order", async () => {
  setUserLookup();
  stub(Order, "findById", () => query({ _id: ids.order, pharmacyId: ids.pharmacy }));
  let owned = false;
  stub(Pharmacy, "findOne", () => query(owned ? { _id: ids.pharmacy } : null));

  const mw = access.requirePharmacyOrderOwner("id");
  let result = await run(mw, { user: { id: ids.pharmacyUser }, params: { id: ids.order } });
  assert.equal(result.res.statusCode, 403);
  owned = true;
  result = await run(mw, { user: { id: ids.pharmacyUser }, params: { id: ids.order } });
  assert.equal(result.nextCalled, true);
});

test("requireOrderPatient only returns delivery data to the ordering patient", async () => {
  setUserLookup();
  stub(Order, "findById", () => query({ _id: ids.order, patientPhone: "9876543210" }));
  const mw = access.requireOrderPatient("id");
  let result = await run(mw, { user: { id: ids.patient }, params: { id: ids.order } });
  assert.equal(result.nextCalled, true);
  result = await run(mw, { user: { id: ids.otherPatient }, params: { id: ids.order } });
  assert.equal(result.res.statusCode, 403);
  result = await run(mw, { user: { id: ids.labUser }, params: { id: ids.order } });
  assert.equal(result.res.statusCode, 403);
});

test("appointment participant check covers patient, own doctor and admin only", async () => {
  setUserLookup();
  stub(Appointment, "findById", () => query({
    _id: ids.appointment,
    patientId: ids.patient,
    patientPhone: "9876543210",
    doctorId: ids.doctorProfile,
  }));
  let doctorOwnsAppointment = true;
  stub(Doctor, "findOne", () => query(doctorOwnsAppointment ? { _id: ids.doctorProfile } : null));
  const mw = access.requireAppointmentParticipant("id");

  for (const [userId, expected] of [
    [ids.patient, true],
    [ids.otherPatient, false],
    [ids.doctorUser, true],
    [ids.admin, true],
    [ids.labUser, false],
  ]) {
    const result = await run(mw, { user: { id: userId }, params: { id: ids.appointment } });
    assert.equal(result.nextCalled, expected, `user ${userId}`);
  }

  doctorOwnsAppointment = false;
  const result = await run(mw, { user: { id: ids.doctorUser }, params: { id: ids.appointment } });
  assert.equal(result.res.statusCode, 403);
});

test("prescription save requires the appointment's own doctor", async () => {
  setUserLookup();
  stub(Appointment, "findById", () => query({ _id: ids.appointment, doctorId: ids.doctorProfile }));
  let owns = false;
  stub(Doctor, "findOne", () => query(owns ? { _id: ids.doctorProfile } : null));

  let result = await run(access.requirePrescriptionSaveDoctor, { user: { id: ids.doctorUser }, body: {} });
  assert.equal(result.res.statusCode, 400);

  result = await run(access.requirePrescriptionSaveDoctor, {
    user: { id: ids.doctorUser },
    body: { appointmentId: ids.appointment },
  });
  assert.equal(result.res.statusCode, 403);

  owns = true;
  result = await run(access.requirePrescriptionSaveDoctor, {
    user: { id: ids.doctorUser },
    body: { appointmentId: ids.appointment },
  });
  assert.equal(result.nextCalled, true);
});

test("lab order list is scoped to the caller", async () => {
  setUserLookup();
  stub(Lab, "findOne", () => query({ _id: ids.lab }));
  let lastFilter;
  stub(LabOrder, "find", (filter) => { lastFilter = filter; return query([]); });

  const call = async (userId) => {
    const req = { user: { id: userId } };
    const res = {
      statusCode: 200,
      status(code) { this.statusCode = code; return this; },
      json(body) { this.body = body; return this; },
    };
    lastFilter = undefined;
    await labOrderController.getLabOrders(req, res);
    return res;
  };

  let res = await call(ids.labUser);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(lastFilter, { labId: ids.lab });

  res = await call(ids.patient);
  assert.equal(res.statusCode, 200);
  assert.equal(lastFilter.$or[0].patientId, ids.patient);
  assert.ok(lastFilter.$or[1].patientPhone.$in.includes("9876543210"));

  res = await call(ids.admin);
  assert.deepEqual(lastFilter, {});

  res = await call(ids.doctorUser);
  assert.equal(res.statusCode, 403);
  assert.equal(lastFilter, undefined);
});

test("OneSignal update is bound to the authenticated user, not a phone in the body", async () => {
  let updatedId;
  stub(User, "findByIdAndUpdate", (id, update) => {
    updatedId = id;
    assert.deepEqual(update, { oneSignalId: "sub-123" });
    return Promise.resolve({ _id: id });
  });
  stub(User, "findOneAndUpdate", () => { throw new Error("must not look up users by phone"); });
  const res = {
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
  await authController.updateOneSignalId(
    { user: { id: ids.patient }, body: { phone: "9123456780", oneSignalId: "sub-123" } },
    res,
  );
  assert.equal(res.statusCode, 200);
  assert.equal(updatedId, ids.patient);

  const bad = { ...res, statusCode: 200 };
  await authController.updateOneSignalId({ user: { id: ids.patient }, body: {} }, bad);
  assert.equal(bad.statusCode, 400);
});
