export function isMysqlDuplicateEntryError(error: unknown): boolean {
  let current: unknown = error;
  while (current && typeof current === "object") {
    const err = current as { code?: unknown; errno?: unknown; cause?: unknown };
    if (err.code === "ER_DUP_ENTRY" || err.errno === 1062) {
      return true;
    }
    current = err.cause;
  }
  return false;
}

export function isMysqlDeadlockError(error: unknown): boolean {
  let current: unknown = error;
  while (current && typeof current === "object") {
    const err = current as { code?: unknown; errno?: unknown; cause?: unknown };
    if (err.code === "ER_LOCK_DEADLOCK" || err.errno === 1213) {
      return true;
    }
    current = err.cause;
  }
  return false;
}