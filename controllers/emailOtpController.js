const emailOtpService = require("../services/emailOtpService");

const STATUS = {
  EMAIL_INVALID: 400,
  EMAIL_CODE_INVALID: 400,
  EMAIL_CODE_EXPIRED: 410,
  EMAIL_CODE_COOLDOWN: 429,
  EMAIL_RATE_LIMIT: 429,
  EMAIL_NOT_CONFIGURED: 503,
  EMAIL_SEND_FAILED: 502,
};

function sendError(res, error, fallback) {
  const status = STATUS[error.code];
  if (!status) {
    console.error(fallback, error.message);
    return res.status(500).json({ success: false, message: "Something went wrong. Please try again." });
  }
  const message = error.code === "EMAIL_NOT_CONFIGURED"
    ? "Email sign-in is not available right now. Please use your mobile number."
    : error.code === "EMAIL_SEND_FAILED"
      ? "We could not send the email. Please check the address and try again."
      : error.message;
  return res.status(status).json({
    success: false,
    code: error.code,
    message,
    ...(error.retryAfterSeconds ? { retryAfterSeconds: error.retryAfterSeconds } : {}),
    ...(error.attemptsLeft != null ? { attemptsLeft: error.attemptsLeft } : {}),
  });
}

const sendEmailCode = async (req, res) => {
  try {
    const result = await emailOtpService.sendEmailCode(req.body?.email, req.ip || "unknown");
    return res.json({
      success: true,
      message: `We sent a 6-digit code to ${result.email}.`,
      expiresInSeconds: result.expiresInSeconds,
      resendAfterSeconds: result.resendAfterSeconds,
    });
  } catch (error) {
    return sendError(res, error, "EMAIL CODE SEND ERROR:");
  }
};

const verifyEmailCode = async (req, res) => {
  try {
    const emailToken = await emailOtpService.verifyEmailCode(req.body?.email, req.body?.code);
    return res.json({ success: true, emailToken });
  } catch (error) {
    return sendError(res, error, "EMAIL CODE VERIFY ERROR:");
  }
};

module.exports = { sendEmailCode, verifyEmailCode };
