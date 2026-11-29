/** Our setup failed. The result is ERROR, not FAIL. */
export class SetupError extends Error {
  constructor(
    message: string,
    readonly step?: string,
  ) {
    super(message);
  }
}
