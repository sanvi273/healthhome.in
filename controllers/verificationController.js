
const User = require("../models/user");
const Verification = require("../models/verification");
const uploadToCloudinary = require("../utils/cloudinaryUpload");
const cloudinary = require("../config/cloudinary");
const crypto = require("crypto");

const mergeDocuments = (existing, incoming) => {
  const merged = (existing || []).map((document) =>
    typeof document?.toObject === "function" ? document.toObject() : document
  );

  for (const document of incoming || []) {
    const normalized = {
      type: String(document?.type || "Verification document").trim(),
      url: String(document?.url || "").trim(),
      publicId: String(document?.publicId || "").trim(),
      fileName: String(document?.fileName || "").trim(),
      mimeType: String(document?.mimeType || "").trim(),
      contentHash: String(document?.contentHash || "").trim(),
      uploadedAt: document?.uploadedAt || new Date(),
    };
    if (!normalized.url) continue;

    const duplicate = merged.some((saved) =>
      (normalized.contentHash && saved.contentHash === normalized.contentHash) ||
      saved.url === normalized.url
    );
    if (!duplicate) merged.push(normalized);
  }

  return merged;
};

// Save review state on both documents, restoring the original values if
// either write fails. This also works on Mongo deployments without sessions.
const saveReviewPair = async (verification, user, update) => {
  const verificationFields = [
    "status", "reviewedBy", "reviewedAt", "approvedBy", "approvedAt",
    "rejectionReason",
  ];
  const userFields = [
    "verificationStatus", "verificationApprovedAt",
    "verificationApprovedBy", "accountStatus",
  ];
  const previousVerification = Object.fromEntries(
    verificationFields.map((field) => [field, verification.get(field)])
  );
  const previousUser = Object.fromEntries(
    userFields.map((field) => [field, user.get(field)])
  );

  update();
  try {
    await verification.save();
    await user.save();
  } catch (error) {
    for (const [field, value] of Object.entries(previousVerification)) {
      verification.set(field, value);
    }
    for (const [field, value] of Object.entries(previousUser)) {
      user.set(field, value);
    }
    await Promise.all([
      verification.save().catch((rollbackError) =>
        console.error("VERIFICATION REVIEW ROLLBACK ERROR:", rollbackError)
      ),
      user.save().catch((rollbackError) =>
        console.error("USER REVIEW ROLLBACK ERROR:", rollbackError)
      ),
    ]);
    throw error;
  }
};

// =====================================================
// CREATE / UPDATE VERIFICATION APPLICATION
// Doctor / Laboratory / Pharmacy
// =====================================================
const createVerification = async (req, res) => {
  try {
    const userId = req.user.id;

    const {
      professionalName,
      licenseNumber,
      organizationName,
      address,
      documents,
      notes,

      // Backward-compatible Flutter fields
      licenseType,
      documentUrl,
      businessName,
      registrationNumber,
    } = req.body;

    const user = await User.findById(userId);

    if (!user) {
      return res.status(404).json({
        success: false,
        message: "User not found",
      });
    }

    if (!["doctor", "laboratory", "pharmacy"].includes(user.role)) {
      return res.status(403).json({
        success: false,
        message: "Verification is only required for Doctor, Laboratory or Pharmacy",
      });
    }

    if (user.verificationStatus === "APPROVED") {
      return res.status(400).json({
        success: false,
        message: "Your account is already verified",
      });
    }

    // Support both the backend's document format and the
    // existing Flutter fields (licenseType + documentUrl).
    let submittedDocuments = Array.isArray(documents)
      ? documents
      : [];

    if (
      submittedDocuments.length === 0 &&
      documentUrl &&
      String(documentUrl).trim()
    ) {
      submittedDocuments = [
        {
          type: licenseType || "Professional Licence",
          url: String(documentUrl).trim(),
        },
      ];
    }

    const submittedOrganization =
      organizationName || businessName || "";

    const submittedNotes = notes || "";

    const submittedAddress =
      address ||
      user.addresses?.[0]?.fullAddress ||
      "";

    let verification = await Verification.findOne({
      userId: user._id,
    }).sort({ createdAt: -1 });

    // Do not overwrite an application currently being reviewed.
    if (verification && verification.status === "UNDER_REVIEW") {
      return res.status(409).json({
        success: false,
        message: "Your application is currently under review",
        verification,
      });
    }

    // Update the application automatically created during registration.
    if (verification && verification.status === "PENDING") {
      verification.professionalName =
        professionalName || user.name;

      verification.licenseNumber =
        licenseNumber || verification.licenseNumber || "";
      verification.registrationNumber =
        registrationNumber || verification.registrationNumber || "";

      verification.organizationName =
        submittedOrganization || verification.organizationName || "";

      verification.address =
        submittedAddress || verification.address || "";

      if (submittedDocuments.length > 0) {
        verification.documents = mergeDocuments(
          verification.documents,
          submittedDocuments
        );
      }

      verification.notes = submittedNotes || verification.notes || "";
      await verification.save();
    } else if (verification && verification.status === "REJECTED") {
      // Resubmission: reuse the same record instead of creating duplicates.
      verification.professionalName =
        professionalName || user.name;

      verification.licenseNumber = licenseNumber || "";
      verification.registrationNumber = registrationNumber || "";
      verification.organizationName = submittedOrganization;
      verification.address = submittedAddress;
      verification.documents = mergeDocuments(
        verification.documents,
        submittedDocuments
      );
      verification.notes = submittedNotes;
      verification.status = "PENDING";

      verification.rejectionReason = "";
      verification.reviewedBy = undefined;
      verification.reviewedAt = undefined;
      verification.approvedBy = undefined;
      verification.approvedAt = undefined;

      await verification.save();
    } else {
      // Create only if no application exists.
      verification = await Verification.create({
        userId: user._id,
        verificationId: user.verificationId,
        role: user.role,
        professionalName: professionalName || user.name,
        licenseNumber: licenseNumber || "",
        registrationNumber: registrationNumber || "",
        organizationName: submittedOrganization,
        address: submittedAddress,
        documents: submittedDocuments,
        notes: submittedNotes,
        status: "PENDING",
      });
    }

    if (!String(verification.licenseNumber || "").trim() ||
        !Array.isArray(verification.documents) ||
        verification.documents.length === 0 ||
        verification.documents.some((document) => !String(document.url || "").trim())) {
      return res.status(400).json({
        success: false,
        message: "Enter your license number and upload at least one verification document before submitting for review.",
      });
    }

    // The applicant has completed the form and sent it to Admin. Keep it in
    // the review queue and show the same status to the applicant.
    verification.status = "UNDER_REVIEW";
    user.verificationStatus = "UNDER_REVIEW";
    await verification.save();
    await user.save();

    return res.status(200).json({
      success: true,
      message: "Verification application submitted to Admin for review",
      verification,
    });
  } catch (error) {
    console.error("CREATE VERIFICATION ERROR:", error);

    return res.status(500).json({
      success: false,
      message: "Server error",
      error: error.message,
    });
  }
};

// Upload and attach a verification document to the applicant's existing record.
const uploadVerificationDocument = async (req, res) => {
  let uploaded;
  let documentSaved = false;
  try {
    if (!req.file) {
      return res.status(400).json({
        success: false,
        message: "Choose a document to upload",
      });
    }

    const user = await User.findById(req.user.id).select(
      "name role verificationStatus verificationId addresses"
    );
    if (!user || !["doctor", "laboratory", "pharmacy"].includes(user.role)) {
      return res.status(403).json({
        success: false,
        message: "Professional account required",
      });
    }
    if (user.verificationStatus === "APPROVED") {
      return res.status(409).json({
        success: false,
        message: "Your verification is already approved",
      });
    }
    if (user.verificationStatus === "UNDER_REVIEW") {
      return res.status(409).json({
        success: false,
        message: "Your application is currently under review",
      });
    }

    const cloudinaryConfig = cloudinary.config();
    if (
      !cloudinaryConfig.cloud_name ||
      !cloudinaryConfig.api_key ||
      !cloudinaryConfig.api_secret
    ) {
      return res.status(503).json({
        success: false,
        message: "Document storage is not configured on the backend",
      });
    }

    let verification = await Verification.findOne({ userId: user._id });
    if (!verification) {
      if (!user.verificationId) {
        return res.status(409).json({
          success: false,
          message: "Your verification application is missing its ID. Contact support.",
        });
      }

      verification = await Verification.findOneAndUpdate(
        { verificationId: user.verificationId },
        {
          $setOnInsert: {
            userId: user._id,
            verificationId: user.verificationId,
            role: user.role,
            professionalName: user.name,
            address: user.addresses?.[0]?.fullAddress || "",
            status: user.verificationStatus || "PENDING",
          },
        },
        { new: true, upsert: true, setDefaultsOnInsert: true }
      );
    }

    // Older applications may be linked only by their internal verification ID.
    // Repair that legacy link before the ownership check; never relink another user.
    if (!verification.userId && verification.verificationId === user.verificationId) {
      verification.userId = user._id;
      await verification.save();
    }

    if (String(verification.userId) !== String(user._id)) {
      return res.status(409).json({
        success: false,
        message: "Verification application ownership could not be confirmed",
      });
    }

    if (verification.status === "APPROVED") {
      return res.status(409).json({
        success: false,
        message: "Your verification is already approved",
      });
    }
    if (verification.status === "UNDER_REVIEW") {
      return res.status(409).json({
        success: false,
        message: "Your application is currently under review",
      });
    }

    const formFields = req.body || {};
    let hasApplicationDetails = false;
    if (Object.prototype.hasOwnProperty.call(formFields, "licenseNumber")) {
      verification.licenseNumber = String(formFields.licenseNumber || "").trim();
      hasApplicationDetails = true;
    }
    if (Object.prototype.hasOwnProperty.call(formFields, "organizationName")) {
      verification.organizationName = String(
        formFields.organizationName || "",
      ).trim();
      hasApplicationDetails = true;
    }
    if (Object.prototype.hasOwnProperty.call(formFields, "registrationNumber")) {
      verification.registrationNumber = String(
        formFields.registrationNumber || "",
      ).trim();
      hasApplicationDetails = true;
    }
    if (hasApplicationDetails) {
      await verification.save();
    }

    const documentType = String(req.body?.type || "Verification document").trim();
    const contentHash = crypto
      .createHash("sha256")
      .update(req.file.buffer)
      .digest("hex");
    const existingDocument = verification.documents.find(
      (document) =>
        document.contentHash === contentHash && document.type === documentType
    );
    if (existingDocument) {
      return res.status(200).json({
        success: true,
        message: "This document is already attached to your application",
        duplicate: true,
        document: existingDocument,
        verificationId: verification.verificationId,
      });
    }

    uploaded = await uploadToCloudinary(req.file, "verifications");
    if (!uploaded?.secure_url || !uploaded?.public_id) {
      throw new Error("Document storage did not return a usable file URL");
    }
    const document = {
      type: documentType,
      url: uploaded.secure_url,
      publicId: uploaded.public_id,
      fileName: req.file.originalname,
      mimeType: req.file.mimetype,
      contentHash,
      uploadedAt: new Date(),
    };
    verification.documents.push(document);
    await verification.save();
    documentSaved = true;

    return res.status(201).json({
      success: true,
      message: "Verification document uploaded successfully",
      document: verification.documents[verification.documents.length - 1],
      verificationId: verification.verificationId,
    });
  } catch (error) {
    console.error("VERIFICATION DOCUMENT UPLOAD ERROR:", error);
    if (uploaded?.public_id && !documentSaved) {
      await cloudinary.uploader
        .destroy(uploaded.public_id, {
          resource_type: uploaded.resource_type || "image",
        })
        .catch((cleanupError) =>
          console.error("CLOUDINARY DOCUMENT CLEANUP ERROR:", cleanupError)
        );
    }
    if (error.code === 11000) {
      return res.status(409).json({
        success: false,
        message: "A verification application already exists for this account",
      });
    }
    return res.status(500).json({
      success: false,
      message: "Unable to upload and save verification document",
    });
  }
};


// =====================================================
// GET MY VERIFICATION
// =====================================================
const getMyVerification = async (req, res) => {
  try {
    const user = await User.findById(req.user.id);
    const verificationId = String(user?.verificationId || "").trim();

    if (!user) {
      return res.status(404).json({
        success: false,
        message: "User not found",
      });
    }

    // Look up by the user's own ID first. Matching by verificationId is only
    // a fallback for old records, and only when the account has one: an empty
    // ID would match another user's application.
    let verification = await Verification.findOne({ userId: user._id })
      .sort({ createdAt: -1 });
    if (!verification && verificationId) {
      verification = await Verification.findOne({ verificationId })
        .sort({ createdAt: -1 });
    }

    // Repair missing application for a pending professional.
    if (
      !verification &&
      ["doctor", "laboratory", "pharmacy"].includes(user.role) &&
      ["PENDING", "UNDER_REVIEW"].includes(user.verificationStatus)
    ) {
      verification = await Verification.create({
        userId: user._id,
        verificationId: user.verificationId,
        role: user.role,
        professionalName: user.name || "",
        licenseNumber: "",
        organizationName: "",
        address: "",
        documents: [],
        notes: "",
        status: user.verificationStatus,
      });
    }

    if (!verification) {
      return res.status(404).json({
        success: false,
        message: "No verification application found",
      });
    }

    // Repair the user reference if necessary.
    if (!verification.userId) {
      verification.userId = user._id;
      await verification.save();
    }

    // The account's status is what the server enforces on every request, so
    // report that one. If the application record says something different,
    // the app would bounce between the dashboard and this page.
    const result = verification.toObject();
    if (["PENDING", "UNDER_REVIEW", "APPROVED", "REJECTED"].includes(user.verificationStatus)) {
      result.status = user.verificationStatus;
    }

    return res.status(200).json({
      success: true,
      verification: result,
    });
  } catch (error) {
    console.error("GET MY VERIFICATION ERROR:", error);

    return res.status(500).json({
      success: false,
      message: "Server error",
      error: error.message,
    });
  }
};


// =====================================================
// ADMIN - GET ALL VERIFICATIONS
// =====================================================
const getAllVerifications = async (req, res) => {
  try {
    const verifications = await Verification.find()
      .populate(
        "userId",
        "name email phone role verificationStatus accountStatus"
      )
      .sort({ createdAt: -1 });

    return res.status(200).json({
      success: true,
      count: verifications.length,
      verifications,
    });
  } catch (error) {
    console.error("GET ALL VERIFICATIONS ERROR:", error);

    return res.status(500).json({
      success: false,
      message: "Server error",
      error: error.message,
    });
  }
};

// =====================================================
// ADMIN - GET PENDING VERIFICATIONS
// =====================================================

// =====================================================
// ADMIN - GET PENDING VERIFICATIONS
// Includes Doctor, Laboratory and Pharmacy
// Also repairs missing verification records safely.
// =====================================================
const getPendingVerifications = async (req, res) => {
  try {
    // Find all professional users who are awaiting verification.
    const pendingUsers = await User.find({
      role: { $in: ["doctor", "laboratory", "pharmacy"] },
      verificationStatus: { $in: ["PENDING", "UNDER_REVIEW"] },
    }).select("_id name email phone role verificationStatus verificationId accountStatus");

    // Ensure every pending professional has a verification record.
    for (const user of pendingUsers) {
      let verification = await Verification.findOne({
        $or: [
          { userId: user._id },
          { verificationId: user.verificationId },
        ],
      });

      if (!verification) {
        // Create only if no matching application exists.
        await Verification.create({
          userId: user._id,
          verificationId: user.verificationId,
          role: user.role,
          professionalName: user.name || "",
          licenseNumber: "",
          organizationName: "",
          address: "",
          documents: [],
          notes: "",
          status: user.verificationStatus,
        });
      } else {
        // Repair a missing user link without replacing existing documents.
        if (!verification.userId) {
          verification.userId = user._id;
          await verification.save();
        }
      }
    }

    // Return pending and under-review applications to Admin.
const verifications = await Verification.find({
  status: { $in: ["PENDING", "UNDER_REVIEW"] },
})
  .populate({
    path: "userId",
    model: User,
    select: "name email phone role verificationStatus accountStatus verificationId",
  })
  .sort({ createdAt: -1 });

console.log(
  "ADMIN PENDING VERIFICATIONS:",
  JSON.stringify(verifications, null, 2)
);

    return res.status(200).json({
      success: true,
      count: verifications.length,
      verifications,
    });
  } catch (error) {
    console.error("GET PENDING VERIFICATIONS ERROR:", error);

    return res.status(500).json({
      success: false,
      message: "Failed to load pending verification applications",
      error: error.message,
    });
  }
};


// =====================================================
// ADMIN - GET SINGLE VERIFICATION
// =====================================================
const getVerificationById = async (req, res) => {
  try {
    const verification = await Verification.findById(req.params.id)
      .populate(
        "userId",
        "name email phone role verificationStatus verificationId accountStatus"
      );

    if (!verification) {
      return res.status(404).json({
        success: false,
        message: "Verification application not found",
      });
    }

    return res.status(200).json({
      success: true,
      verification,
    });
  } catch (error) {
    console.error("GET VERIFICATION ERROR:", error);

    return res.status(500).json({
      success: false,
      message: "Server error",
      error: error.message,
    });
  }
};

// =====================================================
// ADMIN - MARK UNDER REVIEW
// =====================================================
const markUnderReview = async (req, res) => {
  try {
    const verification = await Verification.findById(req.params.id);

    if (!verification) {
      return res.status(404).json({
        success: false,
        message: "Verification application not found",
      });
    }

    if (!["PENDING", "UNDER_REVIEW"].includes(verification.status)) {
      return res.status(400).json({
        success: false,
        message: `Cannot review an application with status ${verification.status}`,
      });
    }

    const user = await User.findById(verification.userId);

    if (!user) {
      return res.status(404).json({
        success: false,
        message: "Associated user not found",
      });
    }

    await saveReviewPair(verification, user, () => {
      verification.status = "UNDER_REVIEW";
      verification.reviewedBy = req.user.id;
      verification.reviewedAt = new Date();
      user.verificationStatus = "UNDER_REVIEW";
    });

    return res.status(200).json({
      success: true,
      message: "Verification marked as under review",
      verification,
    });
  } catch (error) {
    console.error("UNDER REVIEW ERROR:", error);

    return res.status(500).json({
      success: false,
      message: "Server error",
      error: error.message,
    });
  }
};

// =====================================================
// ADMIN - APPROVE VERIFICATION
// =====================================================
const approveVerification = async (req, res) => {
  try {
    const verification = await Verification.findById(req.params.id);

    if (!verification) {
      return res.status(404).json({
        success: false,
        message: "Verification application not found",
      });
    }

    if (!["PENDING", "UNDER_REVIEW"].includes(verification.status)) {
      return res.status(400).json({
        success: false,
        message: `This application is already ${verification.status.toLowerCase()}`,
      });
    }

    const user = await User.findById(verification.userId);

    if (!user) {
      return res.status(404).json({
        success: false,
        message: "Associated user not found",
      });
    }

    if (!String(verification.licenseNumber || "").trim() ||
        !Array.isArray(verification.documents) ||
        verification.documents.length === 0 ||
        verification.documents.some((document) => !String(document.url || "").trim())) {
      return res.status(400).json({
        success: false,
        message: "This application needs a license number and at least one uploaded verification document before approval.",
      });
    }

    const now = new Date();

    await saveReviewPair(verification, user, () => {
      verification.status = "APPROVED";
      verification.reviewedAt = now;
      verification.approvedAt = now;
      verification.reviewedBy = req.user.id;
      verification.approvedBy = req.user.id;
      user.verificationStatus = "APPROVED";
      user.verificationApprovedAt = now;
      user.verificationApprovedBy = req.user.id;
      user.accountStatus = "ACTIVE";
    });

    return res.status(200).json({
      success: true,
      message: "Verification approved successfully",
      verification,
      user: {
        id: user._id,
        name: user.name,
        email: user.email,
        phone: user.phone,
        role: user.role,
        verificationStatus: user.verificationStatus,
        verificationId: user.verificationId,
        accountStatus: user.accountStatus,
      },
    });
  } catch (error) {
    console.error("APPROVE VERIFICATION ERROR:", error);

    return res.status(500).json({
      success: false,
      message: "Server error",
      error: error.message,
    });
  }
};

// =====================================================
// ADMIN - REJECT VERIFICATION
// =====================================================
const rejectVerification = async (req, res) => {
  try {
    const reason = String(req.body?.reason || "").trim();

    if (!reason) {
      return res.status(400).json({
        success: false,
        message: "Please provide a rejection reason",
      });
    }

    const verification = await Verification.findById(req.params.id);

    if (!verification) {
      return res.status(404).json({
        success: false,
        message: "Verification application not found",
      });
    }

    if (!["PENDING", "UNDER_REVIEW"].includes(verification.status)) {
      return res.status(400).json({
        success: false,
        message: `This application is already ${verification.status.toLowerCase()}`,
      });
    }

    const user = await User.findById(verification.userId);

    if (!user) {
      return res.status(404).json({
        success: false,
        message: "Associated user not found",
      });
    }

    await saveReviewPair(verification, user, () => {
      verification.status = "REJECTED";
      verification.rejectionReason = reason;
      verification.reviewedAt = new Date();
      verification.reviewedBy = req.user.id;
      user.verificationStatus = "REJECTED";
    });

    return res.status(200).json({
      success: true,
      message: "Verification rejected",
      verification,
      user: {
        id: user._id,
        name: user.name,
        role: user.role,
        verificationStatus: user.verificationStatus,
      },
    });
  } catch (error) {
    console.error("REJECT VERIFICATION ERROR:", error);

    return res.status(500).json({
      success: false,
      message: "Server error",
      error: error.message,
    });
  }
};

module.exports = {
  createVerification,
  uploadVerificationDocument,
  getMyVerification,
  getAllVerifications,
  getPendingVerifications,
  getVerificationById,
  markUnderReview,
  approveVerification,
  rejectVerification,
};
