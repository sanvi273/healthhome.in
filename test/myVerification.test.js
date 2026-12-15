const test = require("node:test");
const assert = require("node:assert/strict");

const User = require("../models/user");
const Verification = require("../models/verification");
const { getMyVerification } = require("../controllers/verificationController");

const res = () => ({
  statusCode: 200,
  body: null,
  status(code) { this.statusCode = code; return this; },
  json(body) { this.body = body; return this; },
});

const saved = { findById: User.findById, findOne: Verification.findOne };
let queries;

function setup(user, records) {
  queries = [];
  User.findById = async () => user;
  Verification.findOne = (query) => {
    queries.push(query);
    const match = records.find((record) =>
      Object.entries(query).every(([key, value]) => String(record[key]) === String(value)));
    return { sort: async () => match ? { ...match, save: async () => {}, toObject() { return { ...match }; } } : null };
  };
}

test.afterEach(() => {
  User.findById = saved.findById;
  Verification.findOne = saved.findOne;
});

test("reports the account's own status so the app can't loop", async () => {
  setup(
    { _id: "u1", role: "doctor", verificationId: "DOC-1", verificationStatus: "PENDING" },
    [{ userId: "u1", verificationId: "DOC-1", status: "APPROVED" }],
  );
  const r = res();
  await getMyVerification({ user: { id: "u1" } }, r);
  assert.equal(r.statusCode, 200);
  assert.equal(r.body.verification.status, "PENDING");
});

test("an empty verification ID never matches another user's application", async () => {
  setup(
    { _id: "u2", role: "doctor", verificationId: "", verificationStatus: "APPROVED" },
    [{ userId: "someone-else", verificationId: "", status: "APPROVED" }],
  );
  const r = res();
  await getMyVerification({ user: { id: "u2" } }, r);
  assert.equal(r.statusCode, 404);
  assert.deepEqual(queries, [{ userId: "u2" }]);
});

test("old records are still found by verification ID", async () => {
  setup(
    { _id: "u3", role: "pharmacy", verificationId: "PHA-9", verificationStatus: "UNDER_REVIEW" },
    [{ userId: "u3", verificationId: "PHA-9", status: "UNDER_REVIEW" }].map((r) => ({ ...r, userId: undefined })),
  );
  const r = res();
  await getMyVerification({ user: { id: "u3" } }, r);
  assert.equal(r.statusCode, 200);
  assert.equal(r.body.verification.status, "UNDER_REVIEW");
});
