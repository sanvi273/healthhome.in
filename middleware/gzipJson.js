const zlib = require("zlib");

// Compresses JSON API responses with gzip (built into Node, no extra package).
// Lists of doctors, medicines and orders shrink by about 70-90%, which makes
// screens load noticeably faster on mobile data. Android's HTTP client
// decompresses automatically.
const MIN_BYTES = 1024;

const gzipJson = (req, res, next) => {
  const accepts = String(req.headers["accept-encoding"] || "");
  if (!/\bgzip\b/i.test(accepts)) return next();

  const originalJson = res.json.bind(res);
  res.json = (body) => {
    if (res.headersSent) return originalJson(body);
    let text;
    try {
      text = JSON.stringify(body);
    } catch (_) {
      return originalJson(body);
    }
    if (text === undefined || Buffer.byteLength(text) < MIN_BYTES) {
      return originalJson(body);
    }
    const compressed = zlib.gzipSync(text, { level: 6 });
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Content-Encoding", "gzip");
    res.setHeader("Vary", "Accept-Encoding");
    res.setHeader("Content-Length", String(compressed.length));
    return res.end(compressed);
  };
  next();
};

module.exports = gzipJson;
