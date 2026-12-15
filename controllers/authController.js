
const User = require("../models/user");
const termsAcceptanceService = require("../services/termsAcceptanceService");
const firebaseAdminAuth = require("../services/firebaseAdminAuth");
const Verification = require("../models/verification");
const VerificationCounter = require("../models/verificationCounter");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const { sessionTokenOptions } = require("../utils/sessionToken");
const { resolveLoginIdentity } = require("../services/loginIdentity");

// ============================================================
// GENERATE HEALTHHOME VERIFICATION ID
// ============================================================

const generateVerificationId = async (role) => {
    let prefix = "USR";

    if (role === "doctor") {
        prefix = "DOC";
    } else if (role === "laboratory") {
        prefix = "LAB";
    } else if (role === "pharmacy") {
        prefix = "PHA";
    }

    const year = new Date().getFullYear();

    const idPrefix = `HH-${prefix}-${year}-`;
    const pattern = `^${idPrefix}`;
    const latest = await Verification.findOne({
        verificationId: { $regex: pattern },
    }).sort({ verificationId: -1 }).select("verificationId").lean();
    const latestUser = await User.findOne({
        verificationId: { $regex: pattern },
    }).sort({ verificationId: -1 }).select("verificationId").lean();
    const existingSequence = Math.max(
        latest ? Number(latest.verificationId.slice(idPrefix.length)) || 0 : 0,
        latestUser ? Number(latestUser.verificationId.slice(idPrefix.length)) || 0 : 0
    );
    const sequenceKey = `${role}-${year}`;
    const counter = await VerificationCounter.findOneAndUpdate(
        { _id: sequenceKey },
        [{
            $set: {
                value: {
                    $add: [
                        { $max: [{ $ifNull: ["$value", 0] }, existingSequence] },
                        1,
                    ],
                },
            },
        }],
        {
            new: true,
            upsert: true,
            setDefaultsOnInsert: true,
            // Mongoose 9 requires this opt-in for aggregation-pipeline updates.
            updatePipeline: true,
        }
    );

    const nextNumber = String(counter.value).padStart(6, "0");

    return `${idPrefix}${nextNumber}`;
};

// ============================================================
// REGISTER USER
// ============================================================

const registerUser = async (req, res) => {
    try {
        const {
            name,
            email,
            password,
            role,
            phone,
            label,
            fullAddress,
            landmark,
            city,
            state,
            pincode,
            latitude,
            longitude,
        } = req.body;

        // VALIDATE REQUIRED FIELDS
        if (!name || !email || !password || !role || !phone) {
            return res.status(400).json({
                success: false,
                message: "Name, email, password, role and phone are required",
            });
        }

        // NORMALIZE ROLE
        const normalizedRole = String(role).trim().toLowerCase();

        const allowedPublicRoles = [
            "patient",
            "doctor",
            "laboratory",
            "pharmacy",
        ];

        if (!allowedPublicRoles.includes(normalizedRole)) {
            return res.status(400).json({
                success: false,
                message: "Invalid role. Admin accounts cannot be created through public registration.",
            });
        }

        // ADDRESS VALIDATION
        if (!label || !fullAddress || !city || !state || !pincode) {
            return res.status(400).json({
                success: false,
                message: "Address is required. Please provide label, full address, city, state and pincode",
            });
        }

        // NORMALIZE EMAIL
        const normalizedEmail = String(email).trim().toLowerCase();

        // CHECK EMAIL
        const emailExists = await User.findOne({
            email: normalizedEmail,
        });

        if (emailExists) {
            return res.status(400).json({
                success: false,
                message: "Email already exists",
            });
        }

        // NORMALIZE AND CHECK PHONE
        const normalizedPhone = String(phone).trim();

        const phoneExists = await User.findOne({
            phone: normalizedPhone,
        });

        if (phoneExists) {
            return res.status(400).json({
                success: false,
                message: "Phone number already exists",
            });
        }

        // HASH PASSWORD
        const hashedPassword = await bcrypt.hash(password, 10);

        // ACCOUNT STATUS
        let accountStatus = "ACTIVE";
        let verificationStatus = "NOT_REQUIRED";
        let verificationId = "";

        // PROFESSIONAL VERIFICATION
        const isProfessional = [
            "doctor",
            "laboratory",
            "pharmacy",
        ].includes(normalizedRole);

        if (isProfessional) {
            accountStatus = "ACTIVE";
            verificationStatus = "PENDING";

            verificationId = await generateVerificationId(
                normalizedRole
            );
        }

        // CREATE USER
        const user = await User.create({
            name: String(name).trim(),
            email: normalizedEmail,
            password: hashedPassword,
            role: normalizedRole,
            phone: normalizedPhone,

            addresses: [
                {
                    label: String(label).trim(),
                    fullAddress: String(fullAddress).trim(),
                    landmark: landmark
                        ? String(landmark).trim()
                        : "",
                    city: String(city).trim(),
                    state: String(state).trim(),
                    pincode: String(pincode).trim(),

                    latitude:
                        latitude !== undefined &&
                        latitude !== null &&
                        latitude !== ""
                            ? Number(latitude)
                            : null,

                    longitude:
                        longitude !== undefined &&
                        longitude !== null &&
                        longitude !== ""
                            ? Number(longitude)
                            : null,

                    isDefault: true,
                },
            ],

            accountStatus,
            verificationStatus,
            verificationId,
        });

        // ====================================================
        // AUTOMATIC PROFESSIONAL VERIFICATION APPLICATION
        // ====================================================

        if (isProfessional) {
            try {
                await Verification.create({
                    userId: user._id,
                    verificationId: user.verificationId,
                    role: normalizedRole,
                    professionalName: user.name,
                    licenseNumber: "",
                    organizationName: "",
                    address: "",
                    documents: [],
                    notes: "",
                    status: "PENDING",
                });

                console.log(
                    "VERIFICATION CREATED SUCCESSFULLY:",
                    user.verificationId,
                    normalizedRole
                );

            } catch (verificationError) {
                console.error(
                    "VERIFICATION CREATION ERROR:",
                    verificationError
                );

                // Avoid leaving a professional user without
                // a corresponding verification application.
                await User.findByIdAndDelete(user._id);

                throw verificationError;
            }
        }

        // RESPONSE MESSAGE
        let message = "User registered successfully";

        if (normalizedRole === "doctor") {
            message = "Doctor registration submitted successfully. Your account is pending verification.";
        }

        if (normalizedRole === "laboratory") {
            message = "Laboratory registration submitted successfully. Your account is pending verification.";
        }

        if (normalizedRole === "pharmacy") {
            message = "Pharmacy registration submitted successfully. Your account is pending verification.";
        }

        // SUCCESS RESPONSE
        return res.status(201).json({
            success: true,
            message: message,
            user: {
                _id: user._id,
                name: user.name,
                email: user.email,
                role: user.role,
                phone: user.phone,
                accountStatus: user.accountStatus,
                verificationStatus: user.verificationStatus,
                verificationId: user.verificationId,
            },
        });

    } catch (error) {
        console.error("REGISTER ERROR:", error);

        return res.status(500).json({
            success: false,
            message: error.message,
        });
    }
};

// ============================================================
// LOGIN USER
// ============================================================

const loginUser = async (req, res) => {
    try {
        const {
            idToken,
            emailToken,
            role,
            termsAcceptanceToken,
        } = req.body || {};

        // Phone login: Firebase checked the SMS code and signed an ID token.
        // Email login: HealthHome checked the emailed code and signed an
        // email token. Phone accounts are matched by the verified number,
        // email accounts by the verified email address.
        const identity = await resolveLoginIdentity({ idToken, emailToken });
        const requestedRole = String(role || "").trim().toLowerCase();
        const normalizedRole = requestedRole === "lab" ? "laboratory" : requestedRole;
        if (!["patient", "doctor", "laboratory", "pharmacy", "admin"].includes(normalizedRole)) {
            return res.status(400).json({ success: false, message: "Please select a valid account role." });
        }
        if (normalizedRole === "admin") {
            return res.status(403).json({
                success: false,
                code: "ADMIN_PASSWORD_LOGIN_REQUIRED",
                message: "Admin accounts sign in with email or phone and password.",
            });
        }

        const isEmail = identity.method === "email";
        // Only accounts created with email (or the old Google sign-in, whose
        // email Google verified) can log in by email. Phone accounts never
        // match by email, because older ones stored made-up addresses.
        const matches = isEmail
            ? await User.find({
                role: { $ne: "admin" },
                email: identity.email,
                authProvider: { $in: ["email", "google"] },
            }).limit(2)
            : await User.find({
                role: { $ne: "admin" },
                phone: firebaseAdminAuth.phoneLookupQuery(identity.normalizedPhone),
            }).limit(2);

        if (!matches.length) {
            return res.status(404).json({
                success: false,
                code: "ACCOUNT_NOT_FOUND",
                method: identity.method,
                message: isEmail
                    ? "No HealthHome account uses this email. Please sign up."
                    : "No HealthHome account uses this verified phone number. Please sign up.",
            });
        }
        if (matches.length > 1) {
            return res.status(409).json({
                success: false,
                code: "DUPLICATE_PHONE_ACCOUNTS",
                message: isEmail
                    ? "More than one HealthHome account uses this email. Please contact support."
                    : "More than one HealthHome account uses this phone number. Please contact support.",
            });
        }
        const user = matches[0];

        const storedRole = String(user.role || "").trim().toLowerCase();
        const normalizedStoredRole = storedRole === "lab" ? "laboratory" : storedRole;
        if (normalizedStoredRole !== normalizedRole) {
            return res.status(403).json({
                success: false,
                code: "ACCOUNT_ROLE_MISMATCH",
                message: isEmail
                    ? "This email is registered under a different account type. Please select that role."
                    : "This phone number is registered under a different account type. Please select that role.",
            });
        }

        // CHECK ACCOUNT SUSPENSION
        if (user.accountStatus === "SUSPENDED") {
            return res.status(403).json({
                success: false,
                message: user.suspensionReason
                    ? `Your account has been suspended. Reason: ${user.suspensionReason}`
                    : "Your account has been suspended. Please contact HealthHome support.",
            });
        }

        if (normalizedStoredRole !== "admin") {
            const currentTerms = termsAcceptanceService.getCurrentTerms(normalizedStoredRole);
            if (!await termsAcceptanceService.hasCurrentAcceptance(user._id, normalizedStoredRole, currentTerms)) {
                const acceptance = await termsAcceptanceService.findAcceptanceToken(
                    termsAcceptanceToken,
                    normalizedStoredRole,
                    currentTerms,
                    user._id,
                );
                if (!acceptance || !await termsAcceptanceService.associateAcceptance(acceptance._id, user._id, normalizedStoredRole, currentTerms)) {
                    return res.status(428).json({
                        success: false,
                        code: "TERMS_ACCEPTANCE_REQUIRED",
                        message: "Please review and accept the current terms for this role before signing in.",
                    });
                }
            }
        }

        // PROFESSIONAL STATUS
        const isProfessional =
            user.role === "doctor" ||
            user.role === "laboratory" ||
            user.role === "lab" ||
            user.role === "pharmacy";

        // CREATE JWT TOKEN
        const token = jwt.sign(
            {
                id: user._id,
                role: user.role,
                verificationStatus: user.verificationStatus,
            },
            process.env.JWT_SECRET,
            // Users stay signed in until they tap Log out (admins: 12 hours).
            sessionTokenOptions(user.role),
        );

        // RESPONSE MESSAGE
        let message = "Login successful";

        if (
            isProfessional &&
            user.verificationStatus === "PENDING"
        ) {
            message = "Login successful. Your professional account is pending verification.";
        }

        if (
            isProfessional &&
            user.verificationStatus === "UNDER_REVIEW"
        ) {
            message = "Login successful. Your professional documents are currently under review.";
        }

        if (
            isProfessional &&
            user.verificationStatus === "REJECTED"
        ) {
            message = "Login successful. Your professional verification was rejected. Please review your verification details.";
        }

        // SUCCESS RESPONSE
        return res.status(200).json({
            success: true,
            message: message,
            token,
            user: {
                _id: user._id,
                name: user.name,
                email: user.email,
                role: user.role,
                phone: user.phone,
                profileImage: user.profileImage,
                accountStatus: user.accountStatus,
                verificationStatus: user.verificationStatus,
                verificationId: user.verificationId,
                addresses: user.addresses,
            },
        });

    } catch (error) {
        if (error.code === "FIREBASE_ADMIN_CONFIG" ||
            error.code === "FIREBASE_ADMIN_UNAVAILABLE" ||
            error.code === "FIREBASE_ADMIN_PROJECT_MISMATCH") {
            console.error("FIREBASE ADMIN AUTH CONFIGURATION ERROR", error.code);
            return res.status(503).json({
                success: false,
                code: "FIREBASE_AUTH_UNAVAILABLE",
                message: "Phone sign-in is temporarily unavailable. Please try again later.",
            });
        }
        if (error.code === "EMAIL_TOKEN_INVALID") {
            return res.status(401).json({
                success: false,
                code: "EMAIL_TOKEN_INVALID",
                message: error.message,
            });
        }
        if (error.code === "FIREBASE_ID_TOKEN_INVALID" ||
            error.code === "FIREBASE_PHONE_MISSING" ||
            String(error.code || "").startsWith("auth/")) {
            return res.status(401).json({
                success: false,
                code: "FIREBASE_ID_TOKEN_INVALID",
                message: "Your sign-in expired. Please sign in again.",
            });
        }
        console.error("LOGIN ERROR:", error.message);

        return res.status(500).json({
            success: false,
            message: "Unable to sign in right now. Please try again.",
        });
    }
};

// ============================================================
// REFRESH SESSION
// ============================================================
// Called by the app each time it opens. An active user gets a fresh login
// (30 days from now), so people who use the app are never logged out; only
// someone who has not opened it for 30 days must log in again.
// authMiddleware has already rejected expired, invalid or suspended sessions.

const refreshSession = async (req, res) => {
    try {
        const user = await User.findById(req.user.id)
            .select("_id role verificationStatus accountStatus")
            .lean();
        if (!user || user.accountStatus === "SUSPENDED") {
            return res.status(401).json({
                success: false,
                code: "SESSION_EXPIRED",
                message: "Session is no longer valid. Please sign in again.",
            });
        }
        const token = jwt.sign(
            {
                id: user._id,
                role: user.role,
                verificationStatus: user.verificationStatus,
            },
            process.env.JWT_SECRET,
            sessionTokenOptions(user.role),
        );
        return res.json({ success: true, token, role: user.role, verificationStatus: user.verificationStatus });
    } catch (error) {
        console.error("REFRESH SESSION ERROR:", error.message);
        return res.status(500).json({ success: false, message: "Unable to refresh the session." });
    }
};

// ============================================================
// EXPORTS
// ============================================================

module.exports = {
    loginUser,
    refreshSession,
    generateVerificationId,
};
