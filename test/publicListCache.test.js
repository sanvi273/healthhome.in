const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const {
  cachePublicList,
  clearOnWrite,
  clearPublicListCache,
} = require("../middleware/publicListCache");

function makeRes() {
  const res = new EventEmitter();
  res.statusCode = 200;
  res.headers = {};
  res.set = (k, v) => { res.headers[k] = v; return res; };
  res.status = (code) => { res.statusCode = code; return res; };
  res.json = (body) => { res.body = body; return res; };
  return res;
}

// Runs the cache middleware and a fake handler that counts DB "queries".
async function get(url, handler) {
  const req = { method: "GET", originalUrl: url };
  const res = makeRes();
  await new Promise((resolve) => {
    cachePublicList(req, res, async () => { await handler(req, res); resolve(); });
    if (res.headers["X-Cache"] === "HIT") resolve();
  });
  return res;
}

test.beforeEach(() => clearPublicListCache());

test("second request within the TTL is served from cache", async () => {
  let queries = 0;
  const handler = async (req, res) => { queries += 1; res.status(200).json({ success: true, doctors: [1, 2] }); };
  const first = await get("/api/doctors/all", handler);
  const second = await get("/api/doctors/all", handler);
  assert.equal(queries, 1);
  assert.equal(first.headers["X-Cache"], "MISS");
  assert.equal(second.headers["X-Cache"], "HIT");
  assert.deepEqual(second.body, { success: true, doctors: [1, 2] });
});

test("different URLs (query strings) are cached separately", async () => {
  let queries = 0;
  const handler = async (req, res) => { queries += 1; res.json({ success: true, url: req.originalUrl }); };
  await get("/api/medicines/all?category=Tablet", handler);
  const other = await get("/api/medicines/all?category=Capsule", handler);
  assert.equal(queries, 2);
  assert.equal(other.body.url, "/api/medicines/all?category=Capsule");
});

test("errors and success:false answers are never cached", async () => {
  let queries = 0;
  const failing = async (req, res) => { queries += 1; res.status(500).json({ success: false }); };
  await get("/api/labs/all", failing);
  await get("/api/labs/all", failing);
  const soft = async (req, res) => { queries += 1; res.status(200).json({ success: false }); };
  await get("/api/pharmacies/all", soft);
  await get("/api/pharmacies/all", soft);
  assert.equal(queries, 4);
});

test("a successful write clears the cache so edits show immediately", async () => {
  let version = 1;
  const handler = async (req, res) => res.json({ success: true, version });
  await get("/api/medicines/all", handler);
  version = 2;
  assert.equal((await get("/api/medicines/all", handler)).body.version, 1, "still cached");

  const writeRes = makeRes();
  clearOnWrite({ method: "PUT" }, writeRes, () => {});
  writeRes.statusCode = 200;
  writeRes.emit("finish");

  assert.equal((await get("/api/medicines/all", handler)).body.version, 2);
});

test("a failed write does not clear the cache", async () => {
  let version = 1;
  const handler = async (req, res) => res.json({ success: true, version });
  await get("/api/doctors/all", handler);
  version = 2;
  const writeRes = makeRes();
  clearOnWrite({ method: "POST" }, writeRes, () => {});
  writeRes.statusCode = 403;
  writeRes.emit("finish");
  assert.equal((await get("/api/doctors/all", handler)).body.version, 1);
});
