const { createHash } = require("node:crypto");
const fs = require("node:fs/promises");
const net = require("node:net");
const { setTimeout: delay } = require("node:timers/promises");

// A local kernel-owned endpoint gives cooperating processes exclusive access.
// The OS releases it even if the owner is killed during a JSON write.
async function lockAddress(directory, scope) {
  await fs.mkdir(directory, { recursive: true });
  const resolved = await fs.realpath(directory);
  const canonical = process.platform === "win32" ? resolved.toLowerCase() : resolved;
  const key = createHash("sha256").update(canonical);
  if (scope) key.update("\0" + scope);
  const hash = key.digest("hex");
  if (process.platform === "win32") return { path: `\\\\.\\pipe\\mall-archive-${hash}` };
  if (process.platform === "linux") return { path: `\0mall-archive-${hash}` };
  // BSD-family kernels have no abstract Unix sockets. Bind only to loopback.
  return { host: "127.0.0.1", port: 49152 + parseInt(hash.slice(0, 8), 16) % 16384 };
}

function acquire(address) {
  return new Promise((resolve, reject) => {
    const server = net.createServer(socket => socket.destroy());
    server.once("error", reject);
    server.listen({ ...address, exclusive: true }, () => resolve(server));
  });
}

function createArchiveLock(directory, scope = "") {
  let address;
  let queue = Promise.resolve();
  return function run(task, { signal } = {}) {
    const operation = queue.then(async () => {
      signal?.throwIfAborted();
      address ??= await lockAddress(directory, scope);
      const deadline = Date.now() + 60_000;
      let server;
      while (!server) {
        try {
          server = await acquire(address);
        } catch (error) {
          if (error.code !== "EADDRINUSE") throw error;
          if (Date.now() >= deadline) {
            throw Object.assign(new Error("아카이브가 사용 중입니다. 잠시 후 다시 시도하세요."), { statusCode: 503 });
          }
          await delay(30 + Math.random() * 40, undefined, { signal });
        }
      }
      try {
        signal?.throwIfAborted();
        return await task();
      } finally {
        await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      }
    });
    queue = operation.catch(() => {});
    return operation;
  };
}

module.exports = { createArchiveLock };
