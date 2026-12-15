const crypto = require("crypto");
const jwt = require("jsonwebtoken");
const EmailOtp = require("../models/emailOtp");
const AuthRateLimit = require("../models/authRateLimit");
const mailer = require("./mailer");

const CODE_TTL_MS = 10 * 60 * 1000;
const RESEND_COOLDOWN_MS = 45 * 1000;
const MAX_SENDS_PER_EMAIL_PER_HOUR = 5;
const MAX_SENDS_PER_IP_PER_HOUR = 20;
const MAX_ATTEMPTS = 5;
const EMAIL_LOGIN_TOKEN_TTL = "15m";
const EMAIL_LOGIN_TOKEN_TYPE = "email-login";

function otpError(code, message, extra = {}) {
  const error = new Error(message);
  error.code = code;
  Object.assign(error, extra);
  return error;
}

function normalizeEmail(value) {
  const email = String(value || "").trim().toLowerCase();
  if (email.length > 254 ||
      !/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/.test(email) ||
      email.endsWith(".invalid")) {
    return null;
  }
  return email;
}

function hashCode(email, code) {
  return crypto
    .createHmac("sha256", process.env.JWT_SECRET)
    .update(`email-otp:${email}:${code}`)
    .digest("hex");
}

// Counts an action in a fixed time window; false once the limit is passed.
async function allow(key, limit, windowMs) {
  const now = Date.now();
  let doc = await AuthRateLimit.findOneAndUpdate(
    { _id: key },
    { $inc: { count: 1 }, $setOnInsert: { expiresAt: new Date(now + windowMs) } },
    { new: true, upsert: true },
  );
  if (doc.expiresAt.getTime() <= now) {
    doc = await AuthRateLimit.findOneAndUpdate(
      { _id: key },
      { $set: { count: 1, expiresAt: new Date(now + windowMs) } },
      { new: true },
    );
  }
  return doc.count <= limit;
}

function codeEmail(code) {
  const minutes = CODE_TTL_MS / 60000;
  return {
    subject: `${code} is your HealthHome sign-in code`,
    text: `Your HealthHome sign-in code is ${code}. It expires in ${minutes} minutes. ` +
      "If you did not ask for this code, you can ignore this email. Never share this code with anyone.",
    html: `<div style="font-family:Arial,sans-serif;max-width:420px;margin:auto;padding:24px">
<h2 style="color:#0f766e;margin:0 0 12px">HealthHome</h2>
<p>Your sign-in code is:</p>
<p style="font-size:32px;font-weight:bold;letter-spacing:6px;margin:12px 0">${code}</p>
<p>It expires in ${minutes} minutes.</p>
<p style="color:#666;font-size:13px">If you did not ask for this code, you can ignore this email. Never share this code with anyone, including HealthHome staff.</p>
</div>`,
  };
}

async function sendEmailCode(rawEmail, ip = "unknown") {
  const email = normalizeEmail(rawEmail);
  if (!email) throw otpError("EMAIL_INVALID", "Enter a valid email address.");
  if (!mailer.isEmailConfigured()) {
    throw otpError("EMAIL_NOT_CONFIGURED", "Email sign-in is not set up yet.");
  }

  const existing = await EmailOtp.findById(email).lean();
  if (existing) {
    const waitMs = RESEND_COOLDOWN_MS - (Date.now() - new Date(existing.sentAt).getTime());
    if (waitMs > 0) {
      throw otpError("EMAIL_CODE_COOLDOWN", "Please wait before asking for another code.", {
        retryAfterSeconds: Math.ceil(waitMs / 1000),
      });
    }
  }
  if (!await allow(`email-send-ip:${ip}`, MAX_SENDS_PER_IP_PER_HOUR, 60 * 60 * 1000) ||
      !await allow(`email-send:${email}`, MAX_SENDS_PER_EMAIL_PER_HOUR, 60 * 60 * 1000)) {
    throw otpError("EMAIL_RATE_LIMIT", "Too many codes requested. Please try again in an hour.");
  }

  const code = String(crypto.randomInt(0, 1000000)).padStart(6, "0");
  const now = Date.now();
  await EmailOtp.findOneAndUpdate(
    { _id: email },
    {
      $set: {
        codeHash: hashCode(email, code),
        sentAt: new Date(now),
        attempts: 0,
        expiresAt: new Date(now + CODE_TTL_MS),
      },
    },
    { upsert: true },
  );
  try {
    await mailer.sendEmail({ to: email, ...codeEmail(code) });
  } catch (error) {
    await EmailOtp.deleteOne({ _id: email });
    throw error;
  }
  return { email, expiresInSeconds: CODE_TTL_MS / 1000, resendAfterSeconds: RESEND_COOLDOWN_MS / 1000 };
}

async function verifyEmailCode(rawEmail, rawCode) {
  const email = normalizeEmail(rawEmail);
  const code = String(rawCode || "").replace(/\D/g, "");
  if (!email || code.length !== 6) {
    throw otpError("EMAIL_CODE_INVALID", "Enter the 6-digit code from your email.");
  }
  const record = await EmailOtp.findOneAndUpdate(
    { _id: email, expiresAt: { $gt: new Date() }, attempts: { $lt: MAX_ATTEMPTS } },
    { $inc: { attempts: 1 } },
    { new: true },
  );
  if (!record) {
    throw otpError("EMAIL_CODE_EXPIRED", "This code has expired or was tried too many times. Please ask for a new code.");
  }
  const expected = Buffer.from(record.codeHash, "hex");
  const given = Buffer.from(hashCode(email, code), "hex");
  if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) {
    const attemptsLeft = Math.max(0, MAX_ATTEMPTS - record.attempts);
    throw otpError(
      attemptsLeft ? "EMAIL_CODE_INVALID" : "EMAIL_CODE_EXPIRED",
      attemptsLeft
        ? `Wrong code. ${attemptsLeft} ${attemptsLeft === 1 ? "try" : "tries"} left.`
        : "Too many wrong tries. Please ask for a new code.",
      { attemptsLeft },
    );
  }
  await EmailOtp.deleteOne({ _id: email });
  return jwt.sign(
    { typ: EMAIL_LOGIN_TOKEN_TYPE, email },
    process.env.JWT_SECRET,
    { expiresIn: EMAIL_LOGIN_TOKEN_TTL },
  );
}

// Proof that the user just entered the code sent to this email address.
function verifyEmailLoginToken(token) {
  let payload;
  try {
    payload = jwt.verify(String(token || ""), process.env.JWT_SECRET);
  } catch (_) {
    payload = null;
  }
  const email = normalizeEmail(payload?.email);
  if (!payload || payload.typ !== EMAIL_LOGIN_TOKEN_TYPE || !email) {
    throw otpError("EMAIL_TOKEN_INVALID", "Your email verification expired. Please ask for a new code.");
  }
  return { method: "email", email };
}

module.exports = {
  normalizeEmail,
  sendEmailCode,
  verifyEmailCode,
  verifyEmailLoginToken,
  MAX_ATTEMPTS,
};
