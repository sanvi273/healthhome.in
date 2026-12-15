const firebaseAdminAuth = require("./firebaseAdminAuth");
const emailOtpService = require("./emailOtpService");

// A user proves who they are in one of two ways:
//  - phone: Firebase sent an SMS code and returns a signed ID token
//  - email: HealthHome emailed a code and returns a short-lived email token
async function resolveLoginIdentity({ idToken, emailToken } = {}) {
  if (emailToken) {
    return emailOtpService.verifyEmailLoginToken(emailToken);
  }
  return firebaseAdminAuth.verifyFirebaseIdentity(idToken);
}

module.exports = { resolveLoginIdentity };
