// Short-lived cache for public list endpoints (doctors, labs, pharmacies,
// medicines, lab tests). These answers are the same for every user and need
// several database round trips, so caching them for a few minutes makes the
// app's main screens load much faster.
//
// Any successful change made through the API (create/update/delete, ratings,
// verification approval, orders) clears the cache immediately, so providers
// always see their own edits straight away.

// Any change through the API clears the cache at once, so a longer life
// only affects how often unchanged lists are rebuilt.
const TTL_MS = 5 * 60 * 1000;
const MAX_ENTRIES = 100;
const store = new Map();

function cachePublicList(req, res, next) {
  if (req.method !== "GET") return next();

  const key = req.originalUrl;
  const hit = store.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) {
    res.set("X-Cache", "HIT");
    return res.status(200).json(hit.body);
  }
  if (hit) store.delete(key);

  const sendJson = res.json.bind(res);
  res.json = (body) => {
    if (res.statusCode === 200 && body && body.success !== false) {
      if (store.size >= MAX_ENTRIES) store.delete(store.keys().next().value);
      store.set(key, { at: Date.now(), body });
    }
    res.set("X-Cache", "MISS");
    return sendJson(body);
  };
  return next();
}

function clearOnWrite(req, res, next) {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return next();
  res.on("finish", () => {
    if (res.statusCode < 400) store.clear();
  });
  return next();
}

function clearPublicListCache() {
  store.clear();
}

module.exports = { cachePublicList, clearOnWrite, clearPublicListCache, TTL_MS };
