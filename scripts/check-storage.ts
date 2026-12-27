import { existsSync } from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import sharp from "sharp";
import { v7 as uuidv7 } from "uuid";
import { isImageAutoOptimizeEnabled } from "@/lib/storage/image-optimizer";
import {
  deleteStorageObject,
  getS3StorageConfig,
  getStorageDriver,
  getStorageObject,
  putStorageObject,
  resolveLocalStorageRoot,
} from "@/lib/storage/object-storage";
import { resolveTenantLogoDir } from "@/lib/storage/tenant-logo";

const PROBE_READ_BUFFER_HEADROOM_BYTES = 1024;

function loadDotEnvIfPresent(): void {
  const envPath = path.resolve(process.cwd(), ".env");
  if (!existsSync(envPath) || typeof process.loadEnvFile !== "function") {
    return;
  }
  try {
    process.loadEnvFile(envPath);
  } catch (error) {
    const code =
      typeof error === "object" && error !== null && "code" in error
        ? (error as { code?: unknown }).code
        : undefined;
    if (code !== "ENOENT") {
      throw error;
    }
  }
}

function formatMs(startMs: number): string {
  return `${(performance.now() - startMs).toFixed(1)} ms`;
}

function printConfigSummary(driver: "local" | "s3"): void {
  console.log("=== Storage Configuration ===");
  console.log(`STORAGE_DRIVER:      ${driver}`);
  console.log(`IMAGE_AUTO_OPTIMIZE: ${String(isImageAutoOptimizeEnabled())}`);

  if (driver === "local") {
    console.log(`STORAGE_LOCAL_DIR:   ${resolveLocalStorageRoot()}`);
    console.log(`TENANT_LOGO_DIR:     ${resolveTenantLogoDir()}`);
    return;
  }

  const config = getS3StorageConfig();
  const deliveryMode = config.publicBaseUrl
    ? "hybrid (public base URL + authenticated proxy)"
    : "proxy (private bucket)";
  console.log(`S3_BUCKET:           ${config.bucket}`);
  console.log(`S3_REGION:           ${config.region}`);
  console.log(
    `S3_ENDPOINT:         ${config.endpoint ?? "(default AWS endpoint)"}`,
  );
  console.log(`S3_FORCE_PATH_STYLE: ${String(config.forcePathStyle)}`);
  console.log(`S3_KEY_PREFIX:       ${config.keyPrefix || "(none)"}`);
  console.log(`S3_PUBLIC_BASE_URL:  ${config.publicBaseUrl ?? "(not set)"}`);
  console.log(`DELIVERY_MODE:       ${deliveryMode}`);
}

function printFailureHints(driver: "local" | "s3"): void {
  console.error("\nDiagnostic hints:");
  if (driver === "s3") {
    console.error("- Verify S3_BUCKET exists and matches the target bucket name.");
    console.error(
      "- Verify S3_ENDPOINT URL and S3_REGION (use 'auto' for Cloudflare R2).",
    );
    console.error(
      "- Verify S3_FORCE_PATH_STYLE ('true' for MinIO/R2 custom endpoints if needed).",
    );
    console.error(
      "- Verify the API token has PutObject, GetObject, ListBucket, and DeleteObject permissions.",
    );
    console.error("- Verify server system clock is synchronized (NTP).");
    return;
  }

  console.error(
    "- Verify STORAGE_LOCAL_DIR is writable by the current process user.",
  );
  console.error("- Verify sufficient free disk space is available.");
}

async function createProbePngBuffer(): Promise<Buffer> {
  return sharp({
    create: {
      width: 1,
      height: 1,
      channels: 4,
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    },
  })
    .png()
    .toBuffer();
}

async function main(): Promise<void> {
  loadDotEnvIfPresent();

  const driver = getStorageDriver();
  printConfigSummary(driver);

  const probeKey = `_healthcheck/probe-${uuidv7()}.png`;
  const probeBuffer = await createProbePngBuffer();
  const maxBytes = probeBuffer.byteLength + PROBE_READ_BUFFER_HEADROOM_BYTES;

  console.log("\n=== Round-Trip Probe ===");
  console.log(`Probe key:  ${probeKey}`);
  console.log(`Probe size: ${probeBuffer.byteLength} bytes (1x1 PNG)`);

  let putAttempted = false;
  let deleteCompleted = false;
  let primaryError: unknown = null;
  let cleanupError: unknown = null;

  try {
    const putStart = performance.now();
    putAttempted = true;
    const putResult = await putStorageObject({
      key: probeKey,
      body: probeBuffer,
      contentType: "image/png",
    });
    if (!putResult.key || !putResult.key.endsWith(probeKey)) {
      throw new Error(
        `Unexpected storage key returned from PUT: ${putResult.key}`,
      );
    }
    const urlMode = putResult.publicUrl
      ? "public URL returned"
      : "proxy mode (null publicUrl)";
    console.log(
      `[PASS] PUT    ${formatMs(putStart)} | key=${putResult.key} | ${urlMode}`,
    );

    const getStart = performance.now();
    const getResult = await getStorageObject({
      key: probeKey,
      maxBytes,
    });
    if (!getResult) {
      throw new Error("GET returned null immediately after PUT.");
    }
    if (Buffer.compare(getResult.buffer, probeBuffer) !== 0) {
      throw new Error(
        `GET payload mismatch: expected ${probeBuffer.byteLength} bytes, got ${getResult.buffer.byteLength} bytes.`,
      );
    }
    console.log(
      `[PASS] GET    ${formatMs(getStart)} | ${getResult.buffer.byteLength} bytes exact match`,
    );

    const deleteStart = performance.now();
    await deleteStorageObject({ key: probeKey });
    deleteCompleted = true;
    console.log(`[PASS] DELETE ${formatMs(deleteStart)} | probe removed`);

    const verifyStart = performance.now();
    const afterDelete = await getStorageObject({
      key: probeKey,
      maxBytes,
    });
    if (afterDelete !== null) {
      throw new Error("GET still returned an object after DELETE.");
    }
    console.log(
      `[PASS] VERIFY ${formatMs(verifyStart)} | GET returned null after DELETE`,
    );
  } catch (error) {
    primaryError = error;
  } finally {
    if (putAttempted && !deleteCompleted) {
      try {
        await deleteStorageObject({ key: probeKey });
        console.log(`[INFO] CLEANUP probe object removed: ${probeKey}`);
      } catch (err) {
        cleanupError = err;
        const message = err instanceof Error ? err.message : String(err);
        console.error(`[FAIL] CLEANUP failed for ${probeKey}: ${message}`);
      }
    }
  }

  if (primaryError !== null || cleanupError !== null) {
    const err = primaryError ?? cleanupError;
    const message = err instanceof Error ? err.message : String(err);
    console.error(`\nResult: FAIL - ${message}`);
    printFailureHints(driver);
    process.exitCode = 1;
    return;
  }

  console.log("\nResult: PASS - Storage round-trip check succeeded.");
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`Result: FAIL - ${message}`);
  process.exitCode = 1;
});
