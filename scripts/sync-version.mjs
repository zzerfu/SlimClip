import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "..");

const PACKAGE_JSON_PATH = path.join(ROOT_DIR, "package.json");
const PACKAGE_LOCK_PATH = path.join(ROOT_DIR, "package-lock.json");
const CARGO_TOML_PATH = path.join(ROOT_DIR, "src-tauri", "Cargo.toml");
const CARGO_LOCK_PATH = path.join(ROOT_DIR, "src-tauri", "Cargo.lock");
const TAURI_CONF_PATH = path.join(ROOT_DIR, "src-tauri", "tauri.conf.json");

const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

function readJson(filePath) {
  return JSON.parse(readFileSync(filePath, "utf8"));
}

function readCargoPackageVersion(cargoTomlText) {
  const packageSectionMatch = cargoTomlText.match(
    /\[package\][\s\S]*?(?=\r?\n\[|$)/,
  );
  if (!packageSectionMatch) {
    throw new Error("无法在 src-tauri/Cargo.toml 中定位 [package] 段落");
  }
  const versionMatch = packageSectionMatch[0].match(
    /^\s*version\s*=\s*"([^"]+)"/m,
  );
  if (!versionMatch) {
    throw new Error("无法在 src-tauri/Cargo.toml 中定位 version 字段");
  }
  return versionMatch[1];
}

function replaceCargoPackageVersion(cargoTomlText, nextVersion) {
  let replaced = false;
  const updated = cargoTomlText.replace(
    /(\[package\][\s\S]*?^\s*version\s*=\s*")([^"]+)(")/m,
    (_full, prefix, _oldVersion, suffix) => {
      replaced = true;
      return `${prefix}${nextVersion}${suffix}`;
    },
  );
  if (!replaced) {
    throw new Error("更新 src-tauri/Cargo.toml 的 version 字段失败");
  }
  return updated;
}

function replaceCargoLockVersion(cargoLockText, nextVersion) {
  let replaced = false;
  const updated = cargoLockText.replace(
    /(\[\[package\]\]\r?\nname = "slimclip"\r?\nversion = ")([^"]+)(")/m,
    (_full, prefix, _oldVersion, suffix) => {
      replaced = true;
      return `${prefix}${nextVersion}${suffix}`;
    },
  );
  if (!replaced) {
    throw new Error("更新 src-tauri/Cargo.lock 中 slimclip 包版本失败");
  }
  return updated;
}

function checkVersions() {
  const pkg = readJson(PACKAGE_JSON_PATH);
  const tauriConf = readJson(TAURI_CONF_PATH);
  const cargoToml = readFileSync(CARGO_TOML_PATH, "utf8");

  const pkgVersion = pkg.version;
  const tauriVersion = tauriConf.version;
  const cargoVersion = readCargoPackageVersion(cargoToml);

  const unique = new Set([pkgVersion, tauriVersion, cargoVersion]);
  if (unique.size !== 1) {
    console.error("[version-check] 检测到版本号不一致:");
    console.error(`  package.json:            ${pkgVersion}`);
    console.error(`  src-tauri/tauri.conf.json: ${tauriVersion}`);
    console.error(`  src-tauri/Cargo.toml:    ${cargoVersion}`);
    process.exit(1);
  }

  console.log(`[version-check] 版本号一致: ${pkgVersion}`);
}

function syncVersion(rawVersion) {
  const normalized = rawVersion.trim().replace(/^v/, "");
  if (!SEMVER_RE.test(normalized)) {
    console.error(
      `[version-sync] 无效的 SemVer 版本号: "${rawVersion}"（期望如 0.2.0 或 v0.2.0）`,
    );
    process.exit(1);
  }

  const pkg = readJson(PACKAGE_JSON_PATH);
  pkg.version = normalized;
  writeFileSync(PACKAGE_JSON_PATH, `${JSON.stringify(pkg, null, 2)}\n`);

  const lock = readJson(PACKAGE_LOCK_PATH);
  lock.version = normalized;
  if (lock.packages && lock.packages[""]) {
    lock.packages[""].version = normalized;
  }
  writeFileSync(PACKAGE_LOCK_PATH, `${JSON.stringify(lock, null, 2)}\n`);

  const tauriConf = readJson(TAURI_CONF_PATH);
  tauriConf.version = normalized;
  writeFileSync(TAURI_CONF_PATH, `${JSON.stringify(tauriConf, null, 2)}\n`);

  const cargoToml = readFileSync(CARGO_TOML_PATH, "utf8");
  writeFileSync(
    CARGO_TOML_PATH,
    replaceCargoPackageVersion(cargoToml, normalized),
  );

  const cargoLock = readFileSync(CARGO_LOCK_PATH, "utf8");
  writeFileSync(
    CARGO_LOCK_PATH,
    replaceCargoLockVersion(cargoLock, normalized),
  );

  console.log(`[version-sync] 已将 5 处版本清单同步为: ${normalized}`);
}

const arg = process.argv[2];
if (!arg || arg === "--check") {
  checkVersions();
} else {
  syncVersion(arg);
}
