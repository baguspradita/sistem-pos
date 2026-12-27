import { existsSync } from "node:fs";
import path from "node:path";
import {
  DEFAULT_ORPHAN_MIN_AGE_MINUTES,
  runDatabaseOrphanCleanup,
  type OrphanCleanupExecutionResult,
} from "@/lib/storage/orphan-cleanup";

const MAX_SAMPLE_ORPHANS = 50;
const BYTES_PER_KB = 1024;
const BYTES_PER_MB = 1024 * 1024;

type ParsedCliArgs = {
  apply: boolean;
  minAgeMinutes: number;
  help: boolean;
};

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

function formatBytes(bytes: number): string {
  if (bytes >= BYTES_PER_MB) {
    return `${(bytes / BYTES_PER_MB).toFixed(2)} MB (${bytes} bytes)`;
  }
  if (bytes >= BYTES_PER_KB) {
    return `${(bytes / BYTES_PER_KB).toFixed(2)} KB (${bytes} bytes)`;
  }
  return `${bytes} bytes`;
}

function printUsage(): void {
  console.log("Usage: npm run cleanup:storage -- [options]");
  console.log("");
  console.log("Options:");
  console.log(
    "  --apply                  Delete detected orphan objects (default is safe dry-run)",
  );
  console.log(
    `  --min-age-minutes=<n>    Minimum object age in minutes before eligible (default: ${DEFAULT_ORPHAN_MIN_AGE_MINUTES})`,
  );
  console.log("  --help, -h               Show this help message");
}

function parseCliArgs(argv: string[]): ParsedCliArgs {
  let apply = false;
  let minAgeMinutes = DEFAULT_ORPHAN_MIN_AGE_MINUTES;
  let help = false;

  for (const arg of argv) {
    if (arg === "--help" || arg === "-h") {
      help = true;
      continue;
    }
    if (arg === "--apply") {
      apply = true;
      continue;
    }
    if (arg.startsWith("--min-age-minutes=")) {
      const rawValue = arg.slice("--min-age-minutes=".length).trim();
      if (!/^\d+$/.test(rawValue)) {
        throw new Error(
          `Invalid --min-age-minutes value "${rawValue}". Expected a non-negative integer.`,
        );
      }
      const parsed = Number.parseInt(rawValue, 10);
      if (!Number.isSafeInteger(parsed)) {
        throw new Error(
          `Invalid --min-age-minutes value "${rawValue}". Integer is out of safe range.`,
        );
      }
      minAgeMinutes = parsed;
      continue;
    }
    throw new Error(`Unknown option: ${arg}`);
  }

  return { apply, minAgeMinutes, help };
}

function printSummary(
  result: OrphanCleanupExecutionResult,
  minAgeMinutes: number,
): void {
  const modeLabel = result.dryRun
    ? "DRY-RUN (no files deleted)"
    : "APPLY (orphans deleted)";

  console.log("=== Storage Orphan Cleanup Summary ===");
  console.log(`Mode:                ${modeLabel}`);
  console.log(`Min age grace:       ${minAgeMinutes} minutes`);
  console.log(`Scanned objects:     ${result.scannedCount}`);
  console.log(`Retained objects:    ${result.retainedCount}`);
  console.log(`Skipped recent:      ${result.skippedRecentCount}`);
  console.log(`Skipped unknown key: ${result.skippedUnknownKeyCount}`);
  console.log(`Orphans detected:    ${result.orphans.length}`);
  console.log(`Total orphan size:   ${formatBytes(result.totalOrphanBytes)}`);

  if (result.orphans.length > 0) {
    const sample = result.orphans.slice(0, MAX_SAMPLE_ORPHANS);
    console.log(
      `\nOrphan objects (showing ${sample.length} of ${result.orphans.length}):`,
    );
    for (const orphan of sample) {
      console.log(
        `- [${orphan.candidate.source}] ${orphan.candidate.key} (${orphan.reason}, ${formatBytes(orphan.candidate.size)})`,
      );
    }
    if (result.orphans.length > MAX_SAMPLE_ORPHANS) {
      console.log(
        `... and ${result.orphans.length - MAX_SAMPLE_ORPHANS} more.`,
      );
    }
  }

  if (result.dryRun) {
    if (result.orphans.length > 0) {
      console.log("\nRe-run with --apply to delete the detected orphan objects.");
    } else {
      console.log("\nNo orphaned objects found.");
    }
    return;
  }

  console.log(`\nDeleted count:       ${result.deletedCount}`);
  console.log(`Deleted size:        ${formatBytes(result.deletedBytes)}`);
  console.log(`Errors count:        ${result.errors.length}`);

  if (result.errors.length > 0) {
    console.error("\nDeletion errors:");
    for (const err of result.errors) {
      console.error(`- ${err.key}: ${err.message}`);
    }
  }
}

async function main(): Promise<void> {
  loadDotEnvIfPresent();

  let args: ParsedCliArgs;
  try {
    args = parseCliArgs(process.argv.slice(2));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Error: ${message}\n`);
    printUsage();
    process.exitCode = 1;
    return;
  }

  if (args.help) {
    printUsage();
    return;
  }

  try {
    const result = await runDatabaseOrphanCleanup({
      apply: args.apply,
      minAgeMinutes: args.minAgeMinutes,
    });
    printSummary(result, args.minAgeMinutes);
    if (result.errors.length > 0) {
      process.exitCode = 1;
    }
  } finally {
    if (process.env.DATABASE_URL) {
      const dbModule = await import("@/db").catch(() => null);
      await dbModule?.pool.end().catch(() => undefined);
    }
  }
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`Error: ${message}`);
  process.exitCode = 1;
});
