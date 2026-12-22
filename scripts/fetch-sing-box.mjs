import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, copyFileSync } from "node:fs";
import { createHash, timingSafeEqual } from "node:crypto";
import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";

const SING_BOX_VERSION = "1.12.24";

// Integrity (H3, fail-closed): the downloaded archive is executed as the
// bundled proxy sidecar, so its SHA256 must be verified before extraction.
// Fill these from the upstream release asset digests
// (github.com/SagerNet/sing-box release v${SING_BOX_VERSION}, per-asset
// "digest" field), or provide them via environment variables:
//   SING_BOX_SHA256_AARCH64_APPLE_DARWIN
//   SING_BOX_SHA256_X86_64_APPLE_DARWIN
//   SING_BOX_SHA256_X86_64_PC_WINDOWS_MSVC
// If no expected hash is available the script refuses to download/package
// anything -- it never falls back to unverified execution.
const EXPECTED_ARCHIVE_SHA256 = {
  "aarch64-apple-darwin": "74327e8cf7a78c584857a2214d0cfb4b0f29abcde8a063730723236117911b41",
  "x86_64-apple-darwin": "",
  "x86_64-pc-windows-msvc": "",
};

// Binary pin (R2-F10): the stamp file next to the binary is NOT a trust root
// (a pre-planted binary + forged stamp would self-certify). An existing
// binary is reused only when its SHA256 matches a pin from this script or
// SING_BOX_BINARY_SHA256_<TARGET>; with no binary pin the archive is always
// re-downloaded, archive-verified and re-extracted, replacing whatever was
// on disk. Fill these after a verified fetch (script prints binary sha256).
const EXPECTED_BINARY_SHA256 = {
  "aarch64-apple-darwin": "37bc855ecf20b5d81ff4ba4767528107776c424893594f7db548eaac4c5163f3",
  "x86_64-apple-darwin": "",
  "x86_64-pc-windows-msvc": "",
};
const MAX_ARCHIVE_BYTES = 128 * 1024 * 1024;

function sha256Hex(data) {
  return createHash("sha256").update(data).digest("hex");
}

function hashesEqual(a, b) {
  const ba = Buffer.from(a, "hex");
  const bb = Buffer.from(b, "hex");
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

function expectedArchiveSha256(target) {
  const envName = `SING_BOX_SHA256_${target.toUpperCase().replaceAll("-", "_")}`;
  const raw = (process.env[envName] || EXPECTED_ARCHIVE_SHA256[target] || "").trim().toLowerCase();
  const hash = raw.replace(/^sha256:/, "");
  if (!/^[0-9a-f]{64}$/.test(hash)) {
    throw new Error(
      `[sing-box] refusing to fetch ${target}: no valid expected SHA256. ` +
        `Set ${envName} to the SHA256 digest of the pinned v${SING_BOX_VERSION} ` +
        `release archive (from the upstream release asset digest), or fill ` +
        `EXPECTED_ARCHIVE_SHA256 in scripts/fetch-sing-box.mjs. ` +
        `Unverified sidecar binaries are never packaged.`
    );
  }
  return hash;
}

function expectedBinarySha256(target) {
  const envName = `SING_BOX_BINARY_SHA256_${target.toUpperCase().replaceAll("-", "_")}`;
  const raw = (process.env[envName] || EXPECTED_BINARY_SHA256[target] || "").trim().toLowerCase();
  const hash = raw.replace(/^sha256:/, "");
  return /^[0-9a-f]{64}$/.test(hash) ? hash : "";
}

function readStamp(stampPath) {
  if (!existsSync(stampPath)) return null;
  const lines = readFileSync(stampPath, "utf8").split("\n").map((s) => s.trim()).filter(Boolean);
  const stamp = { version: lines[0] || "" };
  for (const line of lines.slice(1)) {
    const idx = line.indexOf("=");
    if (idx > 0) stamp[line.slice(0, idx)] = line.slice(idx + 1);
  }
  return stamp;
}

function verifiedExistingBinary(destPath, stampPath, expectedArchiveHash, target) {
  // Trust root is the pinned binary hash, never the stamp (R2-F10).
  const pinnedBinary = expectedBinarySha256(target);
  if (!pinnedBinary) return false;
  const stamp = readStamp(stampPath);
  if (!stamp || stamp.version !== SING_BOX_VERSION) return false;
  if (!existsSync(destPath) || statSync(destPath).size <= 1024 * 1024) return false;
  if (!stamp.archiveSha256 || !hashesEqual(stamp.archiveSha256, expectedArchiveHash)) return false;
  return hashesEqual(sha256Hex(readFileSync(destPath)), pinnedBinary);
}

/** Reject archive members with absolute or parent-traversing paths before extraction. */
function assertSafeArchiveMembers(archivePath, isZip) {
  let listing;
  try {
    listing = execFileSync("tar", [isZip ? "-tf" : "-tzf", archivePath], { encoding: "utf8" });
  } catch {
    if (!isZip) throw new Error(`[sing-box] cannot list archive members: ${archivePath}`);
    listing = execFileSync("unzip", ["-Z1", archivePath], { encoding: "utf8" });
  }
  for (const name of listing.split("\n").map((x) => x.trim()).filter(Boolean)) {
    const norm = name.replaceAll("\\", "/");
    if (norm.startsWith("/") || /^[a-zA-Z]:/.test(norm) || norm.split("/").includes("..")) {
      throw new Error(`[sing-box] unsafe archive member path, refusing to extract: ${name}`);
    }
  }
}
const TARGET_ASSETS = {
  "aarch64-apple-darwin": {
    archive: `sing-box-${SING_BOX_VERSION}-darwin-arm64.tar.gz`,
    binName: "sing-box",
    outName: "sing-box-aarch64-apple-darwin",
    isZip: false,
  },
  "x86_64-apple-darwin": {
    archive: `sing-box-${SING_BOX_VERSION}-darwin-amd64.tar.gz`,
    binName: "sing-box",
    outName: "sing-box-x86_64-apple-darwin",
    isZip: false,
  },
  "x86_64-pc-windows-msvc": {
    archive: `sing-box-${SING_BOX_VERSION}-windows-amd64.zip`,
    binName: "sing-box.exe",
    outName: "sing-box-x86_64-pc-windows-msvc.exe",
    isZip: true,
  },
};

function defaultHostTargets() {
  if (process.platform === "darwin") {
    return process.arch === "arm64" ? ["aarch64-apple-darwin"] : ["x86_64-apple-darwin"];
  }
  if (process.platform === "win32") {
    return ["x86_64-pc-windows-msvc"];
  }
  return [];
}

function parseTargetsArg(argv) {
  const idx = argv.indexOf("--targets");
  if (idx >= 0 && argv[idx + 1]) {
    return argv[idx + 1]
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return defaultHostTargets();
}

async function fetchBinaryForTarget(target, binDir) {
  const spec = TARGET_ASSETS[target];
  if (!spec) {
    throw new Error(`Unsupported sing-box target triple: ${target}`);
  }
  const destPath = join(binDir, spec.outName);
  const stampPath = join(binDir, `.sing-box-version-${target}`);
  // Resolve the expected hash first: fail closed before any download/reuse.
  const expectedHash = expectedArchiveSha256(target);
  if (verifiedExistingBinary(destPath, stampPath, expectedHash, target)) {
    console.log(
      `[sing-box] already present and hash-verified (v${SING_BOX_VERSION}, archive sha256=${expectedHash}): ${destPath}`
    );
    return true;
  }

  const url = `https://github.com/SagerNet/sing-box/releases/download/v${SING_BOX_VERSION}/${spec.archive}`;
  console.log(`[sing-box] downloading ${url}`);
  const resp = await fetch(url, { redirect: "follow" });
  if (!resp.ok) {
    throw new Error(`Failed to download ${url}: HTTP ${resp.status}`);
  }
  const declared = Number(resp.headers.get("content-length") || 0);
  if (declared > MAX_ARCHIVE_BYTES) {
    throw new Error(`[sing-box] archive too large (${declared} bytes > ${MAX_ARCHIVE_BYTES}), refusing.`);
  }
  const bytes = Buffer.from(await resp.arrayBuffer());
  if (bytes.length > MAX_ARCHIVE_BYTES) {
    throw new Error(`[sing-box] archive too large (${bytes.length} bytes > ${MAX_ARCHIVE_BYTES}), refusing.`);
  }
  const actualHash = sha256Hex(bytes);
  if (!hashesEqual(actualHash, expectedHash)) {
    throw new Error(
      `[sing-box] SHA256 mismatch for ${spec.archive}: expected ${expectedHash}, got ${actualHash}. ` +
        `Refusing to extract or package an unverified sidecar binary.`
    );
  }
  console.log(`[sing-box] sha256 verified ${spec.archive}: ${actualHash}`);
  const tmpDir = join(binDir, `.tmp-${target}`);
  rmSync(tmpDir, { recursive: true, force: true });
  mkdirSync(tmpDir, { recursive: true });

  const archivePath = join(tmpDir, spec.archive);
  writeFileSync(archivePath, bytes);

  try {
    assertSafeArchiveMembers(archivePath, spec.isZip);
    if (spec.isZip) {
      if (process.platform === "win32") {
        try {
          execFileSync("tar", ["-xf", archivePath, "-C", tmpDir], { stdio: "inherit" });
        } catch {
          execFileSync(
            "powershell",
            [
              "-NoProfile",
              "-Command",
              `Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::ExtractToDirectory('${archivePath.replaceAll("'", "''")}', '${tmpDir.replaceAll("'", "''")}')`,
            ],
            { stdio: "inherit" }
          );
        }
      } else {
        execFileSync("unzip", ["-oq", archivePath, "-d", tmpDir], { stdio: "inherit" });
      }
    } else {
      execFileSync("tar", ["-xzf", archivePath, "-C", tmpDir], { stdio: "inherit" });
    }
    const innerFolder = spec.archive.replace(/(\.tar\.gz|\.zip)$/, "");
    const extracted = join(tmpDir, innerFolder, spec.binName);
    if (!existsSync(extracted)) {
      throw new Error(`Expected binary not found in archive: ${extracted}`);
    }
    const stagingPath = `${destPath}.tmp-${process.pid}`;
    copyFileSync(extracted, stagingPath);
    if (!spec.isZip) {
      chmodSync(stagingPath, 0o755);
    }
    const binaryHash = sha256Hex(readFileSync(stagingPath));
    const pinnedBinary = expectedBinarySha256(target);
    if (pinnedBinary && !hashesEqual(binaryHash, pinnedBinary)) {
      rmSync(stagingPath, { force: true });
      throw new Error(
        `[sing-box] binary SHA256 mismatch for ${target}: expected pinned ${pinnedBinary}, got ${binaryHash}. Refusing to package.`
      );
    }
    renameSync(stagingPath, destPath);
    writeFileSync(
      stampPath,
      `${SING_BOX_VERSION}\narchiveSha256=${expectedHash}\nbinarySha256=${binaryHash}\n`,
      "utf8"
    );
    console.log(
      `[sing-box] ready (v${SING_BOX_VERSION}, archive sha256=${expectedHash}, binary sha256=${binaryHash}): ${destPath}`
    );
    return true;
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function main() {
  const targets = parseTargetsArg(process.argv.slice(2));
  if (targets.length === 0) {
    console.log("[sing-box] no targets to fetch on this platform");
    return;
  }
  const binDir = resolve(process.cwd(), "src-tauri", "binaries");
  mkdirSync(binDir, { recursive: true });
  const verifiedThisInvocation = new Set();
  for (const target of targets) {
    if (await fetchBinaryForTarget(target, binDir)) verifiedThisInvocation.add(target);
  }
  if (process.platform === "darwin") {
    const arm64Bin = join(binDir, "sing-box-aarch64-apple-darwin");
    const x64Bin = join(binDir, "sing-box-x86_64-apple-darwin");
    const arm64Stamp = join(binDir, ".sing-box-version-aarch64-apple-darwin");
    const x64Stamp = join(binDir, ".sing-box-version-x86_64-apple-darwin");
    const universalBin = join(binDir, "sing-box-universal-apple-darwin");
    const bothPresent =
      existsSync(arm64Bin) && existsSync(x64Bin) && existsSync(arm64Stamp) && existsSync(x64Stamp);
    // A slice is safe when either this invocation just archive-verified and
    // extracted it, or it was already reusable because its binary hash pin
    // matched. Do not require a binary pin for a freshly archive-verified
    // slice; otherwise universal builds can never use the documented
    // archive-hash-only configuration. The stamp alone is still never a
    // trust root for reuse across invocations.
    const arm64Ready = bothPresent && (verifiedThisInvocation.has("aarch64-apple-darwin") || verifiedExistingBinary(
      arm64Bin,
      arm64Stamp,
      expectedArchiveSha256("aarch64-apple-darwin"),
      "aarch64-apple-darwin"
    ));
    const x64Ready = bothPresent && (verifiedThisInvocation.has("x86_64-apple-darwin") || verifiedExistingBinary(
      x64Bin,
      x64Stamp,
      expectedArchiveSha256("x86_64-apple-darwin"),
      "x86_64-apple-darwin"
    ));
    if (!(arm64Ready && x64Ready) && existsSync(universalBin)) {
      // Never package a stale universal binary built from unverified slices.
      rmSync(universalBin, { force: true });
      console.log(`[sing-box] removed stale universal binary (slices not both hash-verified): ${universalBin}`);
    }
    if (arm64Ready && x64Ready) {
      const universalTmp = `${universalBin}.tmp-${process.pid}`;
      execFileSync("lipo", ["-create", "-output", universalTmp, arm64Bin, x64Bin], {
        stdio: "inherit",
      });
      chmodSync(universalTmp, 0o755);
      renameSync(universalTmp, universalBin);
      console.log(`[sing-box] ready (v${SING_BOX_VERSION}): ${universalBin}`);
    } else if (targets.includes("aarch64-apple-darwin") && targets.includes("x86_64-apple-darwin")) {
      throw new Error("[sing-box] universal macOS slices were requested but not both hash-verified; refusing to leave a partial universal sidecar");
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
