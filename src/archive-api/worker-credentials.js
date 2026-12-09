const { createCipheriv, createDecipheriv, createHmac, randomBytes } = require("node:crypto");

// A recycled loopback port must never receive the session key or plaintext credentials.
function requestKey(secret) {
  return createHmac("sha256", Buffer.from(secret, "hex")).update("mall-collector/worker-auth").digest("hex");
}

function sealJob(secret, job) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(secret, "hex"), iv);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(job), "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]);
}

function openJob(secret, packet) {
  if (packet.length <= 28) throw new Error("Invalid worker packet");
  const decipher = createDecipheriv("aes-256-gcm", Buffer.from(secret, "hex"), packet.subarray(0, 12));
  decipher.setAuthTag(packet.subarray(12, 28));
  const plaintext = Buffer.concat([decipher.update(packet.subarray(28)), decipher.final()]);
  try {
    return JSON.parse(plaintext.toString("utf8"));
  } finally {
    plaintext.fill(0);
  }
}

module.exports = { requestKey, sealJob, openJob };
