const test = require("node:test");
const assert = require("node:assert/strict");

const controller = require("../controllers/accountDeletionController");

const identity = {
  uid: "firebase-uid-1",
  phoneNumber: "+919876543210",
  normalizedPhone: "919876543210",
  storedPhone: "9876543210",
};

const originalDeps = {
  verifyFirebaseIdToken: controller.deps.verifyFirebaseIdToken,
  getFirebaseAuth: controller.deps.getFirebaseAuth,
  destroy: controller.deps.cloudinary.uploader.destroy,
};

const modelMethodNames = ["find", "findOne", "findById", "deleteMany", "deleteOne"];
const originalModelMethods = new Map();

for (const [name, model] of Object.entries(controller.models)) {
  for (const method of modelMethodNames) {
    if (typeof model[method] === "function") {
      const key = `${name}.${method}`;
      originalModelMethods.set(key, model[method]);
    }
  }
}

function responseRecorder() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };
}

function request(role = "patient") {
  return {
    body: { idToken: "valid-id-token-for-delete-tests" },
    user: { id: "66f000000000000000000001", role },
  };
}

function chain(value) {
  return {
    select() {
      return this;
    },
    lean() {
      return Promise.resolve(value);
    },
  };
}

function matchesProfileFilter(filter) {
  return Boolean(filter && filter.$or);
}

let userDoc;
let professionalDoc;
let appointmentDocs;
let verificationDocs;
let deleteCalls;
let deletedFirebaseUids;
let destroyedAssets;
let verifyError;

function reset() {
  userDoc = {
    _id: "66f000000000000000000001",
    role: "patient",
    phone: "9876543210",
    profileImagePublicId: "healthhome/users/patient-profile",
  };
  professionalDoc = null;
  appointmentDocs = [];
  verificationDocs = [];
  deleteCalls = [];
  deletedFirebaseUids = [];
  destroyedAssets = [];
  verifyError = null;

  controller.deps.verifyFirebaseIdToken = async () => {
    if (verifyError) throw verifyError;
    return identity;
  };
  controller.deps.getFirebaseAuth = () => ({
    deleteUser: async (uid) => {
      deletedFirebaseUids.push(uid);
    },
  });
  controller.deps.cloudinary.uploader.destroy = async (publicId, options) => {
    destroyedAssets.push({ publicId, resourceType: options.resource_type });
    return {};
  };

  for (const [name, model] of Object.entries(controller.models)) {
    for (const method of modelMethodNames) {
      if (method === "findById" || method === "findOne") {
        model[method] = (...args) => {
          if (method === "findById") return chain(userDoc);
          if (professionalDoc && matchesProfileFilter(args[0], professionalDoc)) {
            return chain(professionalDoc);
          }
          return chain(null);
        };
      } else if (method === "find") {
        model[method] = () =>
          chain(
            name === "Appointment"
              ? appointmentDocs
              : name === "Verification"
                ? verificationDocs
                : []
          );
      } else {
        model[method] = async (...args) => {
          deleteCalls.push({ model: name, method, filter: args[0] });
          return { deletedCount: 1 };
        };
      }
    }
  }
}

test.after(() => {
  controller.deps.verifyFirebaseIdToken = originalDeps.verifyFirebaseIdToken;
  controller.deps.getFirebaseAuth = originalDeps.getFirebaseAuth;
  controller.deps.cloudinary.uploader.destroy = originalDeps.destroy;
  for (const [key, fn] of originalModelMethods) {
    const [name, method] = key.split(".");
    controller.models[name][method] = fn;
  }
});

test("deletes a patient account and all patient-owned records", async () => {
  reset();
  appointmentDocs = [{
    reports: [{
      storagePublicId: "healthhome/reports/patient-report",
      resourceType: "raw",
    }],
  }];
  const res = responseRecorder();

  await controller.deleteAccount(request("patient"), res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.success, true);
  assert.deepEqual(deletedFirebaseUids, [identity.uid]);
  assert.ok(
    destroyedAssets.some(
      (asset) =>
        asset.publicId === "healthhome/reports/patient-report" &&
        asset.resourceType === "raw"
    )
  );
  assert.ok(
    destroyedAssets.some(
      (asset) =>
        asset.publicId === userDoc.profileImagePublicId &&
        asset.resourceType === "image"
    )
  );

  const deletedModels = deleteCalls.map((call) => call.model);
  for (const model of [
    "Profile",
    "Cart",
    "LabTestCart",
    "Appointment",
    "Prescription",
    "LabOrder",
    "Order",
    "ReconsultationOffer",
    "VideoCallSession",
    "Payment",
    "Rating",
    "Verification",
    "TermsAcceptance",
    "DeviceRegistration",
    "User",
  ]) {
    assert.ok(deletedModels.includes(model), `${model} should be deleted`);
  }
});

test("deletes a doctor profile and owned templates without deleting patient records", async () => {
  reset();
  userDoc = { ...userDoc, role: "doctor" };
  professionalDoc = {
    _id: "66f000000000000000000002",
    phone: "9876543210",
    profileImagePublicId: "healthhome/doctors/profile",
  };
  verificationDocs = [{
    documents: [{
      publicId: "healthhome/verifications/doctor-id",
      resourceType: "image",
    }],
  }];
  const res = responseRecorder();

  await controller.deleteAccount(request("doctor"), res);

  assert.equal(res.statusCode, 200);
  const deletedModels = deleteCalls.map((call) => call.model);
  assert.ok(deletedModels.includes("Doctor"));
  assert.ok(deletedModels.includes("DoctorPrescriptionTemplate"));
  assert.ok(deletedModels.includes("User"));
  assert.ok(
    destroyedAssets.some(
      (asset) => asset.publicId === "healthhome/verifications/doctor-id"
    )
  );

  for (const model of ["Appointment", "Order", "Payment", "Rating", "Prescription"]) {
    assert.ok(!deletedModels.includes(model), `${model} must remain for other users`);
  }
});

test("deletes a lab profile and owned sample collectors without deleting unrelated records", async () => {
  reset();
  userDoc = { ...userDoc, role: "laboratory" };
  professionalDoc = {
    _id: "66f000000000000000000003",
    phone: "9876543210",
    profileImagePublicId: "healthhome/labs/profile",
  };
  const res = responseRecorder();

  await controller.deleteAccount(request("laboratory"), res);

  assert.equal(res.statusCode, 200);
  const deletedModels = deleteCalls.map((call) => call.model);
  assert.ok(deletedModels.includes("Lab"));
  assert.ok(deletedModels.includes("SampleCollector"));
  assert.ok(!deletedModels.includes("Medicine"));
  assert.ok(!deletedModels.includes("DoctorPrescriptionTemplate"));
  assert.ok(deletedModels.includes("User"));
});

test("deletes a pharmacy profile and owned medicines without deleting unrelated records", async () => {
  reset();
  userDoc = { ...userDoc, role: "pharmacy" };
  professionalDoc = {
    _id: "66f000000000000000000004",
    phone: "9876543210",
    profileImagePublicId: "healthhome/pharmacies/profile",
  };
  const res = responseRecorder();

  await controller.deleteAccount(request("pharmacy"), res);

  assert.equal(res.statusCode, 200);
  const deletedModels = deleteCalls.map((call) => call.model);
  assert.ok(deletedModels.includes("Pharmacy"));
  assert.ok(deletedModels.includes("Medicine"));
  assert.ok(!deletedModels.includes("SampleCollector"));
  assert.ok(!deletedModels.includes("DoctorPrescriptionTemplate"));
  assert.ok(deletedModels.includes("User"));
});

test("refuses deletion when the verified phone does not match the account", async () => {
  reset();
  userDoc = { ...userDoc, phone: "+910000000000" };
  const res = responseRecorder();

  await controller.deleteAccount(request("patient"), res);

  assert.equal(res.statusCode, 403);
  assert.equal(res.body.success, false);
  assert.deepEqual(deletedFirebaseUids, []);
  assert.deepEqual(deleteCalls, []);
});

test("returns 503 when Firebase Admin is unavailable and deletes nothing", async () => {
  reset();
  verifyError = Object.assign(new Error("unavailable"), {
    code: "FIREBASE_ADMIN_UNAVAILABLE",
  });
  const res = responseRecorder();

  await controller.deleteAccount(request("patient"), res);

  assert.equal(res.statusCode, 503);
  assert.deepEqual(deletedFirebaseUids, []);
  assert.deepEqual(deleteCalls, []);
});

test("still cleans Mongo records when the Firebase user was already removed", async () => {
  reset();
  controller.deps.getFirebaseAuth = () => ({
    deleteUser: async () => {
      const error = new Error("missing");
      error.code = "auth/user-not-found";
      throw error;
    },
  });
  const res = responseRecorder();

  await controller.deleteAccount(request("patient"), res);

  assert.equal(res.statusCode, 200);
  const deletedModels = deleteCalls.map((call) => call.model);
  assert.ok(deletedModels.includes("Profile"));
  assert.ok(deletedModels.includes("User"));
});

test("an email account is deleted after a fresh email code, with no Firebase account", async () => {
  reset();
  userDoc = { ...userDoc, email: "sanvi@gmail.com", authProvider: "email" };
  const jwt = require("jsonwebtoken");
  process.env.JWT_SECRET = process.env.JWT_SECRET || "test-only-healthhome-secret";
  const emailToken = jwt.sign({ typ: "email-login", email: "sanvi@gmail.com" }, process.env.JWT_SECRET, { expiresIn: "15m" });
  const res = responseRecorder();

  await controller.deleteAccount({ body: { emailToken }, user: { id: userDoc._id, role: "patient" } }, res);

  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.deepEqual(deletedFirebaseUids, []);
  assert.ok(deleteCalls.some((call) => call.model === "User"));
  assert.ok(deleteCalls.some((call) => call.model === "Appointment"));
});

test("refuses email deletion when the verified email belongs to someone else", async () => {
  reset();
  userDoc = { ...userDoc, email: "sanvi@gmail.com", authProvider: "email" };
  const jwt = require("jsonwebtoken");
  process.env.JWT_SECRET = process.env.JWT_SECRET || "test-only-healthhome-secret";
  const emailToken = jwt.sign({ typ: "email-login", email: "other@gmail.com" }, process.env.JWT_SECRET, { expiresIn: "15m" });
  const res = responseRecorder();

  await controller.deleteAccount({ body: { emailToken }, user: { id: userDoc._id, role: "patient" } }, res);

  assert.equal(res.statusCode, 403);
  assert.deepEqual(deleteCalls, []);
});

test("refuses email deletion for a phone account", async () => {
  reset();
  userDoc = { ...userDoc, email: "9876543210@phone.healthhome.invalid", authProvider: "phone" };
  const jwt = require("jsonwebtoken");
  process.env.JWT_SECRET = process.env.JWT_SECRET || "test-only-healthhome-secret";
  const emailToken = jwt.sign({ typ: "email-login", email: "9876543210@phone.healthhome.invalid" }, process.env.JWT_SECRET, { expiresIn: "15m" });
  const res = responseRecorder();

  await controller.deleteAccount({ body: { emailToken }, user: { id: userDoc._id, role: "patient" } }, res);

  assert.equal(res.statusCode, 401);
  assert.deepEqual(deleteCalls, []);
});
