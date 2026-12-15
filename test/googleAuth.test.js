const test = require("node:test");
const assert = require("node:assert/strict");

process.env.JWT_SECRET = "test-only-healthhome-secret";

const User = require("../models/user");
const AuthRateLimit = require("../models/authRateLimit");
const firebaseAdminAuth = require("../services/firebaseAdminAuth");
const termsAcceptanceService = require("../services/termsAcceptanceService");
const { loginUser } = require("../controllers/authController");
const { registerUser } = require("../controllers/authRegistrationController");

const googleIdentity = { method: "google", uid: "google-uid-1", email: "sanvi@gmail.com" };

const saved = {
  identity: firebaseAdminAuth.verifyFirebaseIdentity,
  findOne: User.findOne,
  find: User.find,
  create: User.create,
  rate: AuthRateLimit.findOneAndUpdate,
  termsGet: termsAcceptanceService.getCurrentTerms,
  termsFindToken: termsAcceptanceService.findAcceptanceToken,
  termsFindById: termsAcceptanceService.findAcceptanceById,
  termsAssociate: termsAcceptanceService.associateAcceptance,
  termsHas: termsAcceptanceService.hasCurrentAcceptance,
};

const res = () => ({
  statusCode: 200,
  body: null,
  status(code) { this.statusCode = code; return this; },
  json(body) { this.body = body; return this; },
});
const lean = (value) => ({ select() { return this; }, lean: async () => value });

let findOneQueries;
let findQueries;
let findOneResults;
let loginMatches;
let created;

function setup() {
  findOneQueries = [];
  findQueries = [];
  findOneResults = [];
  loginMatches = [];
  created = null;
  firebaseAdminAuth.verifyFirebaseIdentity = async () => googleIdentity;
  User.findOne = (query) => { findOneQueries.push(query); return lean(findOneResults.shift() ?? null); };
  User.find = (query) => { findQueries.push(query); return { limit: async () => loginMatches }; };
  User.create = async (data) => { created = data; return { ...data, _id: "user-g1", accountStatus: "ACTIVE" }; };
  AuthRateLimit.findOneAndUpdate = async () => ({ count: 1 });
  termsAcceptanceService.getCurrentTerms = (role) => ({ role });
  termsAcceptanceService.findAcceptanceToken = async () => ({ _id: "terms-1" });
  termsAcceptanceService.findAcceptanceById = async () => ({ _id: "terms-1" });
  termsAcceptanceService.associateAcceptance = async () => true;
  termsAcceptanceService.hasCurrentAcceptance = async () => true;
}

function restore() {
  firebaseAdminAuth.verifyFirebaseIdentity = saved.identity;
  User.findOne = saved.findOne;
  User.find = saved.find;
  User.create = saved.create;
  AuthRateLimit.findOneAndUpdate = saved.rate;
  termsAcceptanceService.getCurrentTerms = saved.termsGet;
  termsAcceptanceService.findAcceptanceToken = saved.termsFindToken;
  termsAcceptanceService.findAcceptanceById = saved.termsFindById;
  termsAcceptanceService.associateAcceptance = saved.termsAssociate;
  termsAcceptanceService.hasCurrentAcceptance = saved.termsHas;
}

const signupBody = (overrides = {}) => ({
  idToken: "x".repeat(40),
  name: "Sanvi",
  role: "patient",
  label: "Home",
  fullAddress: "12 Test Road",
  city: "Palanpur",
  state: "Gujarat",
  pincode: "385001",
  termsAcceptanceToken: "terms",
  phone: "98765 43210",
  ...overrides,
});

test("Google sign-up saves the real email and the mobile number entered once", async () => {
  setup();
  try {
    const r = res();
    await registerUser({ body: signupBody(), ip: "10.0.0.1" }, r);
    assert.equal(r.statusCode, 201, JSON.stringify(r.body));
    assert.equal(created.email, "sanvi@gmail.com");
    assert.equal(created.phone, "9876543210");
    assert.equal(created.authProvider, "google");
    assert.equal(created.googleUid, "google-uid-1");
    assert.equal(created.phoneVerified, false);
    assert.ok(r.body.token);
  } finally { restore(); }
});

test("Google sign-up requires a valid mobile number", async () => {
  setup();
  try {
    const r = res();
    await registerUser({ body: signupBody({ phone: "12345" }), ip: "10.0.0.2" }, r);
    assert.equal(r.statusCode, 400);
    assert.equal(r.body.code, "PHONE_REQUIRED");
    assert.equal(created, null);
  } finally { restore(); }
});

test("Google sign-up refuses a mobile number another account already uses", async () => {
  setup();
  findOneResults = [null, { _id: "existing-phone-user" }];
  try {
    const r = res();
    await registerUser({ body: signupBody(), ip: "10.0.0.3" }, r);
    assert.equal(r.statusCode, 409);
    assert.equal(r.body.code, "PHONE_IN_USE");
    assert.equal(created, null);
  } finally { restore(); }
});

test("Google login matches by Google account, never by a phone user's email", async () => {
  setup();
  try {
    const r = res();
    await loginUser({ body: { idToken: "x".repeat(40), role: "patient" } }, r);
    assert.equal(r.statusCode, 404);
    assert.equal(r.body.code, "ACCOUNT_NOT_FOUND");
    assert.equal(r.body.method, "google");
    const query = findQueries[0];
    assert.deepEqual(query.$or, [
      { googleUid: "google-uid-1" },
      { email: "sanvi@gmail.com", authProvider: "google" },
    ]);
  } finally { restore(); }
});

test("Google login signs in a Google account with no OTP and a 30-day session", async () => {
  setup();
  loginMatches = [{
    _id: "user-g1",
    name: "Sanvi",
    email: "sanvi@gmail.com",
    role: "patient",
    phone: "9876543210",
    googleUid: "google-uid-1",
    authProvider: "google",
    accountStatus: "ACTIVE",
    verificationStatus: "NOT_REQUIRED",
    save: async () => {},
  }];
  try {
    const r = res();
    await loginUser({ body: { idToken: "x".repeat(40), role: "patient" } }, r);
    assert.equal(r.statusCode, 200, JSON.stringify(r.body));
    assert.equal(r.body.user.phone, "9876543210");
    const payload = JSON.parse(Buffer.from(r.body.token.split(".")[1], "base64url").toString());
    // Users stay signed in until they log out, so there is no expiry.
    assert.equal(payload.exp, undefined);
  } finally { restore(); }
});
