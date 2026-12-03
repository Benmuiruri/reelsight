export type ErrorCode =
  | "BAD_TIME"
  | "PAST_END"
  | "MISSING_TOOL"
  | "PROCESS_FAILED"
  | "BAD_INPUT"
  | "NOT_FOUND"
  | "MODEL_CHECKSUM";

export class ReelsightError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "ReelsightError";
  }
}
