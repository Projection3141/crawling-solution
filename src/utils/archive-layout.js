const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { version: packageVersion } = require("../../package.json");

function normalizeVersion(value) {
  const match = String(value).trim().match(/^v?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/i);
  if (!match) throw new Error(`아카이브 버전 형식이 올바르지 않습니다: ${value}`);
  return match.slice(1).map(Number).join(".");
}

const ARCHIVE_DIRECTORY = path.resolve(process.env.PRODUCT_ARCHIVE_DIRECTORY ||
  path.join(os.homedir(), "MallCollector", "archive"));
const ARCHIVE_VERSION = normalizeVersion(process.env.PRODUCT_ARCHIVE_VERSION || packageVersion);
const versionDirectory = path.join(ARCHIVE_DIRECTORY, `v${ARCHIVE_VERSION}`);
const ARCHIVE_PATH = path.join(versionDirectory, "archive.json");
function collectionArchivePaths(directory) {
  return {
    cheonyu: path.join(directory, "collection_cheonyu.json"),
    ccdome: path.join(directory, "collection_ccdome.json"),
  };
}
const COLLECTION_ARCHIVE_PATHS = Object.freeze(collectionArchivePaths(versionDirectory));
const EXCHANGE_ARCHIVE_PATH = path.join(versionDirectory, "exchange-rates.json");
const SHIPPING_ARCHIVE_PATH = path.join(versionDirectory, "shipping-status.json");
const versionFolder = /^v\d+\.\d+\.\d+$/i;
const flatProductFile = /^v(\d+\.\d+\.\d+)_(archive\.json(?:\.sync|\.before-mall-groups\.bak|\.option-barcode-checkpoint\.json)?|collection_(?:cheonyu|ccdome)\.json)$/i;

function relocatedArchivePath(file) {
  if (typeof file !== "string" || path.dirname(file) !== ARCHIVE_DIRECTORY) return file;
  const name = path.basename(file);
  if (name === "exchange-rates.json" || name === "shipping-status.json") {
    return path.join(versionDirectory, "legacy", name);
  }
  const match = flatProductFile.exec(name);
  return match ? path.join(ARCHIVE_DIRECTORY, `v${normalizeVersion(match[1])}`, match[2].toLowerCase()) : file;
}

async function ensureDirectory(directory) {
  await fs.mkdir(directory, { recursive: true });
  if (!(await fs.lstat(directory)).isDirectory()) throw new Error(`아카이브 폴더를 확인하세요: ${directory}`);
}

// 먼저 새 이름을 확보하고 나서 이전 이름을 제거한다. 재시작해도 기존 파일을 덮어쓰지 않는다.
async function relocateFile(source, target) {
  await ensureDirectory(path.dirname(target));
  if (path.basename(target) === "archive.json") {
    const marker = await fs.open(`${target}.sync`, "a");
    await marker.close();
  }
  try {
    await fs.link(source, target);
  } catch (error) {
    if (error.code === "ENOENT") return;
    if (error.code === "EEXIST") {
      const [from, to] = await Promise.all([source, target].map(file => fs.lstat(file, { bigint: true })
        .catch(err => { if (err.code !== "ENOENT") throw err; })));
      if (!from || !to || !from.ino || from.ino !== to.ino || from.dev !== to.dev) return;
    } else if (["EOPNOTSUPP", "ENOTSUP", "EPERM", "ENOSYS"].includes(error.code)) {
      // FAT/exFAT에서도 같은 볼륨 내 이동으로 완성된 파일만 노출한다.
      const existing = await fs.lstat(target).catch(err => { if (err.code !== "ENOENT") throw err; });
      if (!existing) await fs.rename(source, target).catch(err => { if (err.code !== "ENOENT") throw err; });
      return;
    } else throw error;
  }
  await fs.unlink(source).catch(error => { if (error.code !== "ENOENT") throw error; });
}

let initialization;
function ensureArchiveLayout() {
  initialization ??= (async () => {
    await ensureDirectory(versionDirectory);
    const entries = await fs.readdir(ARCHIVE_DIRECTORY, { withFileTypes: true });
    // 중단 표시를 먼저 옮겨 통합본 이동 때 만든 표시와 충돌하지 않게 한다.
    entries.sort((a, b) => Number(b.name.endsWith(".sync")) - Number(a.name.endsWith(".sync")));
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const source = path.join(ARCHIVE_DIRECTORY, entry.name);
      const target = relocatedArchivePath(source);
      if (source !== target) await relocateFile(source, target);
    }
    const folders = await fs.readdir(ARCHIVE_DIRECTORY, { withFileTypes: true });
    for (const folder of folders.filter(entry => entry.isDirectory() && versionFolder.test(entry.name))) {
      for (const name of ["exchange-rates.json", "shipping-status.json"]) {
        await fs.writeFile(path.join(ARCHIVE_DIRECTORY, folder.name, name), "[]\n", { flag: "wx" })
          .catch(error => { if (error.code !== "EEXIST") throw error; });
      }
    }
  })().catch(error => { initialization = undefined; throw error; });
  return initialization;
}

function compareVersions(left, right) {
  const a = normalizeVersion(left).split(".").map(Number);
  const b = normalizeVersion(right).split(".").map(Number);
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

// 해당 파일이 있는 이전 릴리즈를 버전 내림차순으로 찾는다.
async function previousArchiveFiles(currentFile) {
  const entries = await fs.readdir(ARCHIVE_DIRECTORY, { withFileTypes: true });
  const folders = entries.filter(entry => entry.isDirectory() && versionFolder.test(entry.name)
    && compareVersions(entry.name, ARCHIVE_VERSION) < 0).map(entry => entry.name).sort((a, b) => compareVersions(b, a));
  const files = [];
  for (const folder of folders) {
    const file = path.join(ARCHIVE_DIRECTORY, folder, path.basename(currentFile));
    const stat = await fs.lstat(file).catch(error => { if (error.code !== "ENOENT") throw error; });
    if (stat?.isFile()) files.push(file);
  }
  return files;
}

module.exports = {
  ARCHIVE_DIRECTORY, ARCHIVE_VERSION, ARCHIVE_PATH, COLLECTION_ARCHIVE_PATHS,
  EXCHANGE_ARCHIVE_PATH, SHIPPING_ARCHIVE_PATH, collectionArchivePaths, ensureArchiveLayout, previousArchiveFiles, relocatedArchivePath,
};
