export type ErrorCode =
  "BAD_TIME" | "PAST_END" | "MISSING_TOOL" | "PROCESS_FAILED";

export class ReelsightError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "ReelsightError";
  }
}
