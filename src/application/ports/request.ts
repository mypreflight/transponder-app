export class RequestFailedError extends Error {
  constructor(
    readonly path: string,
    readonly status: number,
  ) {
    super(`request to ${path} failed with ${status}`);
  }
}

export function isRefusal(error: unknown): boolean {
  return (
    error instanceof RequestFailedError &&
    error.status >= 400 &&
    error.status < 500 &&
    error.status !== 408 &&
    error.status !== 409 &&
    error.status !== 429
  );
}
