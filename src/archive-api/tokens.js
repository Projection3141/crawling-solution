const fs = require("node:fs/promises");
const path = require("node:path");
const { createHash, randomBytes, timingSafeEqual } = require("node:crypto");

const ID = /^[a-f0-9]{32}$/;
const TOKEN = /^mc_([a-f0-9]{32})_([A-Za-z0-9_-]{43})$/;
const DAY = 24 * 60 * 60 * 1000;

function invalid(message) {
  return Object.assign(new Error(message), { statusCode: 400 });
}

async function optional(operation) {
  try {
    return await operation;
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

function createTokenStore(directory) {
  const recordPath = (id) => path.join(directory, id + ".json");
  const markerPath = (id, kind) => path.join(directory, id + "." + kind);
  const hash = (value) => createHash("sha256").update(value).digest();

  async function readRecord(id) {
    const record = await optional(fs.readFile(recordPath(id), "utf8"));
    return record === null ? null : JSON.parse(record);
  }

  function publicInfo(record, used, revoked) {
    return {
      id: record.id, name: record.name, scope: record.scope,
      createdAt: record.createdAt, expiresAt: record.expiresAt,
      lastUsedAt: used?.mtime.toISOString() || null,
      revokedAt: revoked?.mtime.toISOString() || null,
    };
  }

  async function issue({ name, scope = "read", expiresInDays = 30 } = {}) {
    if (typeof name !== "string" || !name.trim() || name.trim().length > 80) {
      throw invalid("토큰 이름을 1~80자로 입력해 주세요.");
    }
    if (scope !== "read" && scope !== "write") throw invalid("권한은 read 또는 write여야 합니다.");
    if (!Number.isInteger(expiresInDays) || expiresInDays < 1 || expiresInDays > 365) {
      throw invalid("유효 기간을 1~365일 사이의 정수로 입력해 주세요.");
    }
    const id = randomBytes(16).toString("hex");
    const token = "mc_" + id + "_" + randomBytes(32).toString("base64url");
    const now = Date.now();
    const record = {
      id, name: name.trim(), scope, digest: hash(token).toString("hex"),
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + expiresInDays * DAY).toISOString(),
    };

    await fs.mkdir(directory, { recursive: true, mode: 0o700 });
    const temp = recordPath(id) + ".tmp";
    await fs.writeFile(temp, JSON.stringify(record), { mode: 0o600, flag: "wx" });
    try {
      await fs.rename(temp, recordPath(id));
    } finally {
      await fs.rm(temp, { force: true });
    }
    return { token, info: publicInfo(record) };
  }

  async function authenticate(token) {
    const match = typeof token === "string" && TOKEN.exec(token);
    if (!match) return null;
    const id = match[1];
    const record = await readRecord(id);
    if (!record || !["read", "write"].includes(record.scope) || !(Date.parse(record.expiresAt) > Date.now())) return null;
    const expected = Buffer.from(record.digest, "hex");
    const actual = hash(token);
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;
    if (await optional(fs.stat(markerPath(id, "revoked")))) return null;
    // Usage tracking never rewrites the credential or its revocation state.
    await fs.writeFile(markerPath(id, "used"), "", { mode: 0o600 });
    return { ...publicInfo(record), lastUsedAt: new Date().toISOString() };
  }

  async function list() {
    const entries = await optional(fs.readdir(directory)) || [];
    const names = entries.filter((file) => /^[a-f0-9]{32}\.json$/.test(file));
    const result = await Promise.all(names.map(async (file) => {
      const id = file.slice(0, -5);
      const [record, used, revoked] = await Promise.all([
        readRecord(id), optional(fs.stat(markerPath(id, "used"))), optional(fs.stat(markerPath(id, "revoked"))),
      ]);
      return publicInfo(record, used, revoked);
    }));
    return result.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async function revoke(id) {
    if (typeof id !== "string" || !ID.test(id) || !await readRecord(id)) return false;
    try {
      await fs.writeFile(markerPath(id, "revoked"), "", { flag: "wx", mode: 0o600 });
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
    return true;
  }

  return { issue, authenticate, list, revoke };
}

module.exports = { createTokenStore };
