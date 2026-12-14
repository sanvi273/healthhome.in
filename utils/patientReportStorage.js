const uploadToCloudinary = require("./cloudinaryUpload");
const cloudinary = require("../config/cloudinary");

const detectPatientReportFormat = (buffer) => {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4) return null;

  if (
    buffer[0] === 0xff &&
    buffer[1] === 0xd8 &&
    buffer[2] === 0xff
  ) {
    return { fileType: "image/jpeg", format: "jpg" };
  }

  if (
    buffer.length >= 8 &&
    buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  ) {
    return { fileType: "image/png", format: "png" };
  }

  if (
    buffer.length >= 12 &&
    buffer.toString("ascii", 0, 4) === "RIFF" &&
    buffer.toString("ascii", 8, 12) === "WEBP"
  ) {
    return { fileType: "image/webp", format: "webp" };
  }

  if (buffer.toString("ascii", 0, 5) === "%PDF-") {
    return { fileType: "application/pdf", format: "pdf" };
  }

  return null;
};

const uploadPatientReport = async (file) => {
  const detected = detectPatientReportFormat(file?.buffer);
  if (!detected) {
    const error = new Error("Report must be a valid JPG, PNG, WebP or PDF file.");
    error.statusCode = 400;
    throw error;
  }

  const uploaded = await uploadToCloudinary(
    file,
    "appointment_reports",
    { type: "authenticated" },
  );
  const storagePublicId = String(uploaded?.public_id || "").trim();
  const resourceType = String(uploaded?.resource_type || "").trim();
  const fileFormat = String(uploaded?.format || detected.format).trim();

  if (!storagePublicId || !resourceType || !fileFormat) {
    throw new Error("Cloud storage did not return a complete report reference.");
  }

  return {
    fileName: file.originalname || "Patient Report",
    fileType: detected.fileType,
    storagePublicId,
    resourceType,
    fileFormat,
    uploadedAt: new Date(),
  };
};

const isAllowedLegacyCloudinaryUrl = (value) => {
  try {
    const uri = new URL(String(value || ""));
    const cloudName = String(process.env.CLOUDINARY_CLOUD_NAME || "").trim();
    return uri.protocol === "https:" &&
      uri.hostname === "res.cloudinary.com" &&
      cloudName.length > 0 &&
      uri.pathname.startsWith(`/${cloudName}/`);
  } catch (_) {
    return false;
  }
};

// ------------------------------------------------------------
// FAST REPORT DELIVERY
// Phone photos are often 3-5 MB. Doctors view them on a phone screen, so
// photo reports are delivered as a JPEG limited to 1600 px (usually 150-400
// KB). The original stays untouched in Cloudinary. PDFs are sent as stored.
// Recently opened reports are kept in memory for a few minutes so reopening
// is instant. Access checks always run before this function is called.
// ------------------------------------------------------------

const REPORT_CACHE_TTL_MS = 10 * 60 * 1000;
const REPORT_CACHE_MAX_ITEMS = 40;
const REPORT_CACHE_MAX_BYTES = 60 * 1024 * 1024;
const REPORT_CACHE_MAX_ITEM_BYTES = 8 * 1024 * 1024;
const PREVIEW_TRANSFORMATION = "w_1600,h_1600,c_limit,q_auto:good,f_jpg";
const FETCH_TIMEOUT_MS = 20000;

const reportCache = new Map();
let reportCacheBytes = 0;

const cacheKeyFor = (report) =>
  String(report?.storagePublicId || report?.fileUrl || "").trim();

const readCachedReport = (key) => {
  if (!key) return null;
  const entry = reportCache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    reportCache.delete(key);
    reportCacheBytes -= entry.bytes.length;
    return null;
  }
  // Refresh position so the most recently used reports stay longest.
  reportCache.delete(key);
  reportCache.set(key, entry);
  return { bytes: entry.bytes, fileType: entry.fileType };
};

const storeCachedReport = (key, delivered) => {
  if (!key || delivered.bytes.length > REPORT_CACHE_MAX_ITEM_BYTES) return;
  const previous = reportCache.get(key);
  if (previous) {
    reportCache.delete(key);
    reportCacheBytes -= previous.bytes.length;
  }
  reportCache.set(key, {
    ...delivered,
    expiresAt: Date.now() + REPORT_CACHE_TTL_MS,
  });
  reportCacheBytes += delivered.bytes.length;
  while (
    reportCache.size > REPORT_CACHE_MAX_ITEMS ||
    reportCacheBytes > REPORT_CACHE_MAX_BYTES
  ) {
    const [oldestKey, oldest] = reportCache.entries().next().value;
    reportCache.delete(oldestKey);
    reportCacheBytes -= oldest.bytes.length;
  }
};

const isPdfReport = (report) =>
  String(report?.fileFormat || "").toLowerCase() === "pdf" ||
  String(report?.fileType || "").toLowerCase().includes("pdf") ||
  /\.pdf(\?|$)/i.test(String(report?.fileUrl || ""));

// Signed, server-side-only URL for a smaller copy of an image report.
const previewUrlFor = (report) => {
  if (isPdfReport(report)) return "";

  if (report?.storagePublicId && report?.resourceType === "image") {
    return cloudinary.url(report.storagePublicId, {
      resource_type: "image",
      type: "authenticated",
      sign_url: true,
      secure: true,
      raw_transformation: PREVIEW_TRANSFORMATION,
      format: "jpg",
    });
  }

  if (
    !report?.storagePublicId &&
    isAllowedLegacyCloudinaryUrl(report?.fileUrl) &&
    String(report.fileUrl).includes("/image/upload/")
  ) {
    return String(report.fileUrl).replace(
      "/image/upload/",
      `/image/upload/${PREVIEW_TRANSFORMATION}/`,
    );
  }

  return "";
};

const originalUrlFor = (report) => {
  if (report?.storagePublicId && report?.resourceType && report?.fileFormat) {
    return cloudinary.utils.private_download_url(
      report.storagePublicId,
      report.fileFormat,
      {
        resource_type: report.resourceType,
        type: "authenticated",
        expires_at: Math.floor(Date.now() / 1000) + 60,
        attachment: false,
      },
    );
  }
  if (isAllowedLegacyCloudinaryUrl(report?.fileUrl)) {
    // Legacy uploads used Cloudinary's public delivery type. Fetch them through
    // this authenticated, ownership-checked endpoint instead of returning the
    // public storage URL to the Flutter client.
    return report.fileUrl;
  }
  return "";
};

const fetchReportBytes = async (url) => {
  const options = { redirect: "error" };
  if (typeof AbortSignal !== "undefined" && AbortSignal.timeout) {
    options.signal = AbortSignal.timeout(FETCH_TIMEOUT_MS);
  }
  const response = await fetch(url, options);
  if (!response.ok) {
    const error = new Error("Stored report file could not be retrieved.");
    error.statusCode = response.status === 404 ? 404 : 502;
    throw error;
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  const detected = detectPatientReportFormat(bytes);
  if (!detected) {
    const error = new Error("Stored report is not a supported image or PDF.");
    error.statusCode = 415;
    throw error;
  }
  return { bytes, fileType: detected.fileType };
};

const getPatientReportBytes = async (report) => {
  const cacheKey = cacheKeyFor(report);
  const cached = readCachedReport(cacheKey);
  if (cached) return cached;

  const originalUrl = originalUrlFor(report);
  if (!originalUrl) {
    const error = new Error("Stored report file reference is unavailable.");
    error.statusCode = 404;
    throw error;
  }

  let delivered = null;
  let previewUrl = "";
  try {
    previewUrl = previewUrlFor(report);
  } catch (_) {
    // Could not build a smaller-copy URL; the original file is used below.
    previewUrl = "";
  }
  if (previewUrl) {
    try {
      delivered = await fetchReportBytes(previewUrl);
    } catch (_) {
      // Fall back to the original file if the smaller copy is unavailable
      // (for example, if the Cloudinary account restricts transformations).
      delivered = null;
    }
  }

  if (!delivered) delivered = await fetchReportBytes(originalUrl);

  storeCachedReport(cacheKey, delivered);
  return delivered;
};

module.exports = {
  detectPatientReportFormat,
  uploadPatientReport,
  getPatientReportBytes,
  isAllowedLegacyCloudinaryUrl,
};
