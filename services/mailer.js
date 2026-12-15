// Sends email through Brevo's HTTPS API. Render's free plan blocks the
// normal email (SMTP) ports, so an HTTPS email API is used instead.
const BREVO_URL = "https://api.brevo.com/v3/smtp/email";

function mailError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function isEmailConfigured() {
  return Boolean(process.env.BREVO_API_KEY && process.env.EMAIL_FROM);
}

async function sendEmail({ to, subject, text, html }) {
  if (!isEmailConfigured()) {
    throw mailError("EMAIL_NOT_CONFIGURED", "Email sending is not set up.");
  }
  let response;
  try {
    response = await fetch(BREVO_URL, {
      method: "POST",
      headers: {
        "api-key": process.env.BREVO_API_KEY,
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify({
        sender: {
          email: process.env.EMAIL_FROM,
          name: process.env.EMAIL_FROM_NAME || "HealthHome",
        },
        to: [{ email: to }],
        subject,
        textContent: text,
        htmlContent: html,
      }),
      signal: AbortSignal.timeout(15000),
    });
  } catch (cause) {
    const error = mailError("EMAIL_SEND_FAILED", "Unable to reach the email service.");
    error.cause = cause;
    throw error;
  }
  if (!response.ok) {
    console.error("EMAIL SEND FAILED", response.status);
    throw mailError("EMAIL_SEND_FAILED", "The email service refused the message.");
  }
}

module.exports = { sendEmail, isEmailConfigured };
