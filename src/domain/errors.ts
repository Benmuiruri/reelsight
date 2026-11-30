export type ErrorCode = "BAD_TIME" | "PAST_END";

export class ReelsightError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "ReelsightError";
  }
}
