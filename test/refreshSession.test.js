const test = require("node:test");
const assert = require("node:assert/strict");
const jwt = require("jsonwebtoken");

process.env.JWT_SECRET = "test-only-healthhome-secret";

const User = require("../models/user");
const { refreshSession } = require("../controllers/authController");
const authMiddleware = require("../middleware/authMiddleware");

const res = () => ({
  statusCode: 200,
  body: null,
  status(code) { this.statusCode = code; return this; },
  json(body) { this.body = body; return this; },
});

const withUser = (user, run) => async () => {
  const original = User.findById;
  User.findById = () => ({ select() { return this; }, lean: async () => user });
  try { await run(); } finally { User.findById = original; }
};

const lifetime = (token) => {
  const payload = jwt.decode(token);
  return payload.exp - payload.iat;
};

test("an active user's login never expires", withUser(
  { _id: "u1", role: "patient", verificationStatus: "NOT_REQUIRED", accountStatus: "ACTIVE" },
  async () => {
    const r = res();
    await refreshSession({ user: { id: "u1" } }, r);
    assert.equal(r.statusCode, 200);
    assert.equal(jwt.decode(r.body.token).exp, undefined);
  },
));

test("admin sessions stay at 12 hours", withUser(
  { _id: "a1", role: "admin", verificationStatus: "NOT_REQUIRED", accountStatus: "ACTIVE" },
  async () => {
    const r = res();
    await refreshSession({ user: { id: "a1" } }, r);
    assert.equal(lifetime(r.body.token), 12 * 60 * 60);
  },
));

test("suspended users are told their session ended", withUser(
  { _id: "u2", role: "patient", accountStatus: "SUSPENDED" },
  async () => {
    const r = res();
    await refreshSession({ user: { id: "u2" } }, r);
    assert.equal(r.statusCode, 401);
    assert.equal(r.body.code, "SESSION_EXPIRED");
  },
));

test("an expired login is rejected with SESSION_EXPIRED", async () => {
  const token = jwt.sign({ id: "u1", role: "patient" }, process.env.JWT_SECRET, { expiresIn: -10 });
  const r = res();
  let nextCalled = false;
  await authMiddleware({ headers: { authorization: `Bearer ${token}` } }, r, () => { nextCalled = true; });
  assert.equal(nextCalled, false);
  assert.equal(r.statusCode, 401);
  assert.equal(r.body.code, "SESSION_EXPIRED");
});
