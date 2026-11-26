/**
 * Returns a human-readable detail string for an unknown error value.
 * Uses the Error message when available, otherwise falls back to String().
 */
export function toErrorDetail(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
