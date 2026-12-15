const test = require("node:test");
const assert = require("node:assert/strict");
const jwt = require("jsonwebtoken");

process.env.JWT_SECRET = "test-only-healthhome-secret";

const User = require("../models/user");
const AuthRateLimit = require("../models/authRateLimit");
const { adminLogin, MAX_FAILED_ATTEMPTS } = require("../controllers/adminAuthController");
const { loginUser } = require("../controllers/authController");

// Fictional test credentials, set the same way .env provides them.
const ENV = {
  ADMIN_EMAIL: "Admin@Example.com",
  ADMIN_PHONE: "9876543210",
  ADMIN_PASSWORD: "Correct-Horse-42",
};

const adminAccount = {
  _id: "64b0000000000000000000aa",
  name: "HealthHome Admin",
  email: "admin@example.com",
  phone: "9876543210",
  role: "admin",
  accountStatus: "ACTIVE",
  verificationStatus: "NOT_REQUIRED",
  verificationId: "",
  addresses: [],
};

const originals = [];
function stub(model, name, fn) {
  originals.push([model, name, model[name]]);
  model[name] = fn;
}

let failures;
let accountInDb;
let lastQuery;
let savedEnv;
let ipCounter = 0;

test.beforeEach(() => {
  savedEnv = {};
  for (const [k, v] of Object.entries(ENV)) {
    savedEnv[k] = process.env[k];
    process.env[k] = v;
  }
  failures = new Map();
  accountInDb = { ...adminAccount };
  stub(User, "findOne", (query) => {
    if (query.role) lastQuery = query;
    const found = query.role === "admin" ? accountInDb : null;
    return {
      select: () => ({
        lean: () => Promise.resolve(found),
        then: (resolve, reject) => Promise.resolve(found).then(resolve, reject),
      }),
    };
  });
  stub(User, "find", (query) => ({
    select: () => ({
      limit: () => Promise.resolve(query.role === "admin" && accountInDb ? [accountInDb] : []),
    }),
  }));
  stub(AuthRateLimit, "findById", (id) => ({
    select() { return this; },
    lean: () => Promise.resolve(failures.has(id)
      ? { count: failures.get(id), expiresAt: new Date(Date.now() + 60000) }
      : null),
  }));
  stub(AuthRateLimit, "findOneAndUpdate", (filter) => {
    failures.set(filter._id, (failures.get(filter._id) || 0) + 1);
    return Promise.resolve({ count: failures.get(filter._id) });
  });
  stub(AuthRateLimit, "deleteOne", (filter) => {
    failures.delete(filter._id);
    return Promise.resolve({ deletedCount: 1 });
  });
});

test.afterEach(() => {
  while (originals.length) {
    const [model, name, fn] = originals.pop();
    model[name] = fn;
  }
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});

async function call(handler, body) {
  ipCounter += 1;
  const res = {
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
  await handler({ body, ip: `10.0.0.${ipCounter}` }, res);
  return res;
}

test("admin signs in with the .env email and password", async () => {
  const res = await call(adminLogin, { identifier: " admin@example.COM ", password: ENV.ADMIN_PASSWORD });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.success, true);
  assert.equal(res.body.user.role, "admin");
  const decoded = jwt.verify(res.body.token, process.env.JWT_SECRET);
  assert.equal(decoded.id, adminAccount._id);
  assert.equal(decoded.role, "admin");
  assert.ok(decoded.exp - decoded.iat <= 12 * 60 * 60);
  assert.equal(lastQuery.role, "admin");
});

test("admin signs in with the .env phone in 10-digit or +91 form", async () => {
  for (const identifier of ["9876543210", "+91 98765 43210", "919876543210"]) {
    const res = await call(adminLogin, { identifier, password: ENV.ADMIN_PASSWORD });
    assert.equal(res.statusCode, 200, identifier);
  }
});

test("anything other than the .env credentials is rejected with one message", async () => {
  const attempts = [
    { identifier: "admin@example.com", password: "wrong-password" },
    { identifier: "someone-else@example.com", password: ENV.ADMIN_PASSWORD },
    { identifier: "9123456780", password: ENV.ADMIN_PASSWORD },
    // e.g. an old password stored in the database is not accepted
    { identifier: "admin@example.com", password: "old-database-password" },
    { identifier: "admin@example.com", password: ENV.ADMIN_PASSWORD.toLowerCase() },
  ];
  const messages = new Set();
  for (const body of attempts) {
    const res = await call(adminLogin, body);
    assert.equal(res.statusCode, 401, JSON.stringify(body));
    assert.equal(res.body.token, undefined);
    messages.add(res.body.message);
  }
  assert.equal(messages.size, 1);
});

test("missing fields are rejected", async () => {
  assert.equal((await call(adminLogin, { identifier: "admin@example.com" })).statusCode, 400);
  assert.equal((await call(adminLogin, { password: ENV.ADMIN_PASSWORD })).statusCode, 400);
  assert.equal((await call(adminLogin, {})).statusCode, 400);
});

test("locks after repeated failures, even with the right password", async () => {
  for (let i = 0; i < MAX_FAILED_ATTEMPTS; i += 1) {
    assert.equal((await call(adminLogin, { identifier: "admin@example.com", password: "wrong" })).statusCode, 401);
  }
  const locked = await call(adminLogin, { identifier: "admin@example.com", password: ENV.ADMIN_PASSWORD });
  assert.equal(locked.statusCode, 429);
  assert.equal(locked.body.token, undefined);
});

test("successful login clears earlier failures", async () => {
  await call(adminLogin, { identifier: "admin@example.com", password: "wrong" });
  assert.equal(failures.size, 1);
  assert.equal((await call(adminLogin, { identifier: "admin@example.com", password: ENV.ADMIN_PASSWORD })).statusCode, 200);
  assert.equal(failures.size, 0);
});

test("suspended admin account cannot sign in", async () => {
  accountInDb.accountStatus = "SUSPENDED";
  const res = await call(adminLogin, { identifier: "admin@example.com", password: ENV.ADMIN_PASSWORD });
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.token, undefined);
});

test("no admin login at all when .env credentials are not set", async () => {
  delete process.env.ADMIN_PASSWORD;
  const res = await call(adminLogin, { identifier: "admin@example.com", password: "anything" });
  assert.equal(res.statusCode, 503);
  assert.equal(res.body.code, "ADMIN_LOGIN_NOT_CONFIGURED");
});

test("first sign-in with the .env credentials creates the admin account", async () => {
  accountInDb = null;
  let created;
  stub(User, "create", async (doc) => {
    created = doc;
    return { _id: "64b0000000000000000000bb", addresses: [], profileImage: "", verificationId: "", ...doc };
  });
  const res = await call(adminLogin, { identifier: "9876543210", password: ENV.ADMIN_PASSWORD });
  assert.equal(res.statusCode, 200);
  assert.equal(created.role, "admin");
  assert.equal(created.phone, "9876543210");
  assert.equal(created.email, "admin@example.com");
  assert.equal(created.password, undefined, "no password is stored; .env is the source of truth");
  assert.equal(jwt.verify(res.body.token, process.env.JWT_SECRET).id, "64b0000000000000000000bb");
});

function stubLookups({ phoneTaken = false, emailTaken = false } = {}) {
  const patient = { _id: "64b0000000000000000000cc", role: "patient" };
  stub(User, "findOne", (query) => {
    let found = null;
    if (!query.role && query.phone) found = phoneTaken ? patient : null;
    if (!query.role && query.email) found = emailTaken ? patient : null;
    return {
      select: () => ({
        lean: () => Promise.resolve(found),
        then: (resolve, reject) => Promise.resolve(found).then(resolve, reject),
      }),
    };
  });
}

test("admin phone already used by a patient: patient untouched, admin still signs in", async () => {
  accountInDb = null;
  stubLookups({ phoneTaken: true });
  let created;
  stub(User, "create", async (doc) => { created = doc; return { _id: "64b0000000000000000000dd", ...doc }; });
  stub(User, "findOneAndUpdate", () => { throw new Error("must never modify the patient account"); });
  stub(User, "updateOne", () => { throw new Error("must never modify the patient account"); });
  const res = await call(adminLogin, { identifier: "9876543210", password: ENV.ADMIN_PASSWORD });
  assert.equal(res.statusCode, 200);
  assert.equal(created.role, "admin");
  assert.equal(created.phone, "", "shared phone is not copied onto the admin record");
  assert.equal(created.email, "admin@example.com");
});

test("admin email and phone both used by others: separate admin record with fallback email", async () => {
  accountInDb = null;
  stubLookups({ phoneTaken: true, emailTaken: true });
  let created;
  stub(User, "create", async (doc) => { created = doc; return { _id: "64b0000000000000000000ee", ...doc }; });
  const res = await call(adminLogin, { identifier: "admin@example.com", password: ENV.ADMIN_PASSWORD });
  assert.equal(res.statusCode, 200);
  assert.equal(created.phone, "");
  assert.equal(created.email, "env-admin@admin.healthhome.invalid");
});

test("wrong password never creates an admin account", async () => {
  accountInDb = null;
  stub(User, "create", async () => { throw new Error("must not create on failed login"); });
  const res = await call(adminLogin, { identifier: "9876543210", password: "wrong" });
  assert.equal(res.statusCode, 401);
});

test("phone OTP login refuses the admin role", async () => {
  const firebaseAdminAuth = require("../services/firebaseAdminAuth");
  stub(firebaseAdminAuth, "verifyFirebaseIdentity", async () => ({
    method: "phone", uid: "u1", phoneNumber: "+919876543210", normalizedPhone: "919876543210", storedPhone: "9876543210",
  }));
  stub(User, "find", () => { throw new Error("must not look up accounts for admin OTP login"); });
  const res = await call(loginUser, { idToken: "x".repeat(40), role: "admin" });
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.code, "ADMIN_PASSWORD_LOGIN_REQUIRED");
});
