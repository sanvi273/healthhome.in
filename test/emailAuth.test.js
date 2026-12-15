const test = require("node:test");
const assert = require("node:assert/strict");

process.env.JWT_SECRET = "test-only-healthhome-secret";

const User = require("../models/user");
const AuthRateLimit = require("../models/authRateLimit");
const firebaseAdminAuth = require("../services/firebaseAdminAuth");
const termsAcceptanceService = require("../services/termsAcceptanceService");
const { loginUser } = require("../controllers/authController");
const { registerUser } = require("../controllers/authRegistrationController");

const jwt = require("jsonwebtoken");
const EmailOtp = require("../models/emailOtp");
const mailer = require("../services/mailer");
const emailOtpService = require("../services/emailOtpService");

const emailToken = (email = "sanvi@gmail.com") =>
  jwt.sign({ typ: "email-login", email }, process.env.JWT_SECRET, { expiresIn: "15m" });

const saved = {
  identity: firebaseAdminAuth.verifyFirebaseIdentity,
  otpFindById: EmailOtp.findById,
  otpUpdate: EmailOtp.findOneAndUpdate,
  otpDelete: EmailOtp.deleteOne,
  send: mailer.sendEmail,
  configured: mailer.isEmailConfigured,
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
let otpStore;
let sentMail;
let firebaseCalled;

function setup() {
  findOneQueries = [];
  findQueries = [];
  findOneResults = [];
  loginMatches = [];
  created = null;
  otpStore = new Map();
  sentMail = [];
  firebaseCalled = false;
  firebaseAdminAuth.verifyFirebaseIdentity = async () => { firebaseCalled = true; throw new Error("not used"); };
  EmailOtp.findById = (id) => ({ lean: async () => otpStore.get(id) ?? null });
  EmailOtp.findOneAndUpdate = async (query, update) => {
    const current = otpStore.get(query._id);
    if (update.$set) { otpStore.set(query._id, { _id: query._id, ...update.$set }); return null; }
    if (!current || current.expiresAt <= query.expiresAt.$gt || current.attempts >= query.attempts.$lt) return null;
    current.attempts += update.$inc.attempts;
    return { ...current };
  };
  EmailOtp.deleteOne = async ({ _id }) => { otpStore.delete(_id); };
  mailer.sendEmail = async (message) => { sentMail.push(message); };
  mailer.isEmailConfigured = () => true;
  User.findOne = (query) => { findOneQueries.push(query); return lean(findOneResults.shift() ?? null); };
  User.find = (query) => { findQueries.push(query); return { limit: async () => loginMatches }; };
  User.create = async (data) => { created = data; return { ...data, _id: "user-g1", accountStatus: "ACTIVE" }; };
  AuthRateLimit.findOneAndUpdate = async () => ({ count: 1, expiresAt: new Date(Date.now() + 60000) });
  termsAcceptanceService.getCurrentTerms = (role) => ({ role });
  termsAcceptanceService.findAcceptanceToken = async () => ({ _id: "terms-1" });
  termsAcceptanceService.findAcceptanceById = async () => ({ _id: "terms-1" });
  termsAcceptanceService.associateAcceptance = async () => true;
  termsAcceptanceService.hasCurrentAcceptance = async () => true;
}

function restore() {
  firebaseAdminAuth.verifyFirebaseIdentity = saved.identity;
  EmailOtp.findById = saved.otpFindById;
  EmailOtp.findOneAndUpdate = saved.otpUpdate;
  EmailOtp.deleteOne = saved.otpDelete;
  mailer.sendEmail = saved.send;
  mailer.isEmailConfigured = saved.configured;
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
  emailToken: emailToken(),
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

const codeFrom = (mail) => mail.text.match(/\b(\d{6})\b/)[1];

test("an email code is sent, stored only as a hash, and works once", async () => {
  setup();
  try {
    await emailOtpService.sendEmailCode(" Sanvi@Gmail.com ", "10.0.0.9");
    assert.equal(sentMail.length, 1);
    const code = codeFrom(sentMail[0]);
    const stored = otpStore.get("sanvi@gmail.com");
    assert.ok(stored);
    assert.ok(!JSON.stringify(stored).includes(code));

    const token = await emailOtpService.verifyEmailCode("sanvi@gmail.com", code);
    assert.deepEqual(emailOtpService.verifyEmailLoginToken(token), { method: "email", email: "sanvi@gmail.com" });
    await assert.rejects(emailOtpService.verifyEmailCode("sanvi@gmail.com", code), { code: "EMAIL_CODE_EXPIRED" });
  } finally { restore(); }
});

test("a wrong email code is refused and the code locks after 5 tries", async () => {
  setup();
  try {
    await emailOtpService.sendEmailCode("sanvi@gmail.com");
    const code = codeFrom(sentMail[0]);
    const wrong = code === "000000" ? "111111" : "000000";
    for (let left = 4; left >= 1; left -= 1) {
      await assert.rejects(emailOtpService.verifyEmailCode("sanvi@gmail.com", wrong), { code: "EMAIL_CODE_INVALID", attemptsLeft: left });
    }
    await assert.rejects(emailOtpService.verifyEmailCode("sanvi@gmail.com", wrong), { code: "EMAIL_CODE_EXPIRED" });
    await assert.rejects(emailOtpService.verifyEmailCode("sanvi@gmail.com", code), { code: "EMAIL_CODE_EXPIRED" });
  } finally { restore(); }
});

test("a new email code can't be requested again within 45 seconds", async () => {
  setup();
  try {
    await emailOtpService.sendEmailCode("sanvi@gmail.com");
    await assert.rejects(emailOtpService.sendEmailCode("sanvi@gmail.com"), { code: "EMAIL_CODE_COOLDOWN" });
    assert.equal(sentMail.length, 1);
  } finally { restore(); }
});

test("bad addresses and made-up phone addresses are refused", async () => {
  setup();
  try {
    await assert.rejects(emailOtpService.sendEmailCode("not-an-email"), { code: "EMAIL_INVALID" });
    await assert.rejects(emailOtpService.sendEmailCode("9876543210@phone.healthhome.invalid"), { code: "EMAIL_INVALID" });
    assert.equal(sentMail.length, 0);
  } finally { restore(); }
});

test("a normal login token can't be used as email proof", () => {
  const sessionToken = jwt.sign({ id: "u1", role: "patient" }, process.env.JWT_SECRET);
  assert.throws(() => emailOtpService.verifyEmailLoginToken(sessionToken), { code: "EMAIL_TOKEN_INVALID" });
  assert.throws(() => emailOtpService.verifyEmailLoginToken("junk"), { code: "EMAIL_TOKEN_INVALID" });
});

test("email sign-up saves the verified email and the mobile number entered once", async () => {
  setup();
  try {
    const r = res();
    await registerUser({ body: signupBody(), ip: "10.0.0.1" }, r);
    assert.equal(r.statusCode, 201, JSON.stringify(r.body));
    assert.equal(created.email, "sanvi@gmail.com");
    assert.equal(created.phone, "9876543210");
    assert.equal(created.authProvider, "email");
    assert.equal(created.phoneVerified, false);
    assert.equal(firebaseCalled, false);
    assert.ok(r.body.token);
  } finally { restore(); }
});

test("email sign-up requires a valid mobile number", async () => {
  setup();
  try {
    const r = res();
    await registerUser({ body: signupBody({ phone: "12345" }), ip: "10.0.0.2" }, r);
    assert.equal(r.statusCode, 400);
    assert.equal(r.body.code, "PHONE_REQUIRED");
    assert.equal(created, null);
  } finally { restore(); }
});

test("email sign-up refuses a mobile number another account already uses", async () => {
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

test("email sign-up refuses an email that already has an account", async () => {
  setup();
  findOneResults = [{ _id: "existing-email-user" }];
  try {
    const r = res();
    await registerUser({ body: signupBody(), ip: "10.0.0.4" }, r);
    assert.equal(r.statusCode, 409);
    assert.equal(r.body.code, "ACCOUNT_ALREADY_EXISTS");
  } finally { restore(); }
});

test("email login only matches email (or old Google) accounts, never phone accounts", async () => {
  setup();
  try {
    const r = res();
    await loginUser({ body: { emailToken: emailToken(), role: "patient" } }, r);
    assert.equal(r.statusCode, 404);
    assert.equal(r.body.code, "ACCOUNT_NOT_FOUND");
    assert.equal(r.body.method, "email");
    assert.deepEqual(findQueries[0], {
      role: { $ne: "admin" },
      email: "sanvi@gmail.com",
      authProvider: { $in: ["email", "google"] },
    });
  } finally { restore(); }
});

test("email login signs in with a login that never expires", async () => {
  setup();
  loginMatches = [{
    _id: "user-e1",
    name: "Sanvi",
    email: "sanvi@gmail.com",
    role: "patient",
    phone: "9876543210",
    authProvider: "email",
    accountStatus: "ACTIVE",
    verificationStatus: "NOT_REQUIRED",
    save: async () => {},
  }];
  try {
    const r = res();
    await loginUser({ body: { emailToken: emailToken(), role: "patient" } }, r);
    assert.equal(r.statusCode, 200, JSON.stringify(r.body));
    assert.equal(r.body.user.phone, "9876543210");
    assert.equal(jwt.decode(r.body.token).exp, undefined);
  } finally { restore(); }
});

test("an expired or fake email token is refused at login", async () => {
  setup();
  try {
    const expired = jwt.sign({ typ: "email-login", email: "sanvi@gmail.com" }, process.env.JWT_SECRET, { expiresIn: -10 });
    const r = res();
    await loginUser({ body: { emailToken: expired, role: "patient" } }, r);
    assert.equal(r.statusCode, 401);
    assert.equal(r.body.code, "EMAIL_TOKEN_INVALID");
  } finally { restore(); }
});
