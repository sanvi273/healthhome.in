// Removes ALL HealthHome test data from MongoDB before launch.
//
// SAFE BY DEFAULT:
//   node scripts/resetDatabase.js
//     -> only SHOWS how many records each collection has. Changes nothing.
//
// TO ACTUALLY DELETE (after a backup is written):
//   node scripts/resetDatabase.js --delete --confirm=DELETE-ALL-TEST-DATA
//
// What it does with --delete:
//   1. Saves every collection to backups/<date-time>/<collection>.json first.
//      If any backup fails, nothing is deleted.
//   2. Deletes every document in every collection (indexes are kept).
//   3. Keeps admin accounts (role "admin") so the admin dashboard still works.
//
// It uses MONGO_URL from backend/.env, i.e. whichever database .env points to.

require("dotenv").config();
const fs = require("fs");
const path = require("path");
const mongoose = require("mongoose");

const CONFIRM_TEXT = "DELETE-ALL-TEST-DATA";
const args = process.argv.slice(2);
const wantsDelete = args.includes("--delete");
const confirmed = args.includes(`--confirm=${CONFIRM_TEXT}`);

// Documents kept in these collections; everything else is removed.
const KEEP = {
  users: { role: "admin" },
};

function maskedHost(uri) {
  try {
    return new URL(uri.replace(/^mongodb\+srv:/, "https:").replace(/^mongodb:/, "http:")).host;
  } catch (_) {
    return "(unknown host)";
  }
}

async function main() {
  const uri = process.env.MONGO_URL || process.env.MONGO_URI || process.env.MONGODB_URI;
  if (!uri) throw new Error("MONGO_URL is missing from backend/.env");

  if (wantsDelete && !confirmed) {
    throw new Error(`To delete, add exactly: --confirm=${CONFIRM_TEXT}`);
  }

  await mongoose.connect(uri);
  const db = mongoose.connection.db;
  const { EJSON } = mongoose.mongo.BSON;

  const collections = (await db.listCollections({}, { nameOnly: true }).toArray())
    .map((c) => c.name)
    .filter((name) => !name.startsWith("system."))
    .sort();

  console.log(`Database: ${db.databaseName} on ${maskedHost(uri)}`);
  console.log(wantsDelete ? "MODE: BACKUP + DELETE" : "MODE: DRY RUN (nothing will be changed)");
  console.log("");

  const plan = [];
  for (const name of collections) {
    const keepFilter = KEEP[name];
    const total = await db.collection(name).countDocuments();
    const kept = keepFilter ? await db.collection(name).countDocuments(keepFilter) : 0;
    plan.push({ name, total, kept, remove: total - kept, keepFilter });
    console.log(
      `${name.padEnd(32)} total ${String(total).padStart(6)}   ` +
      `delete ${String(total - kept).padStart(6)}   keep ${kept}${keepFilter ? " (admin)" : ""}`,
    );
  }
  const toRemove = plan.reduce((sum, p) => sum + p.remove, 0);
  console.log("");
  console.log(`Records that would be deleted: ${toRemove}`);

  if (!wantsDelete) {
    console.log("");
    console.log("Nothing was changed. To back up and delete, run:");
    console.log(`  node scripts/resetDatabase.js --delete --confirm=${CONFIRM_TEXT}`);
    return;
  }

  // 1. Backup everything first.
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backupDir = path.join(__dirname, "..", "backups", stamp);
  fs.mkdirSync(backupDir, { recursive: true });
  for (const { name } of plan) {
    const docs = await db.collection(name).find({}).toArray();
    fs.writeFileSync(
      path.join(backupDir, `${name}.json`),
      EJSON.stringify(docs, null, 2, { relaxed: false }),
    );
  }
  console.log(`Backup written to ${backupDir}`);

  // 2. Delete.
  for (const { name, keepFilter, remove } of plan) {
    if (!remove) continue;
    const filter = keepFilter ? { $nor: [keepFilter] } : {};
    const result = await db.collection(name).deleteMany(filter);
    console.log(`Deleted ${result.deletedCount} from ${name}`);
  }
  console.log("");
  console.log("Done. All test data was removed; admin accounts were kept.");
}

main()
  .catch((error) => {
    console.error("RESET FAILED:", error.message);
    process.exitCode = 1;
  })
  .finally(async () => {
    if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
  });
