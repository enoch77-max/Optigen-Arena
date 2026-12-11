export const CONNECT_DELAYS = [250, 700, 1500, 3000] as const;
export const POLL_FAILURE_LIMIT = 4;

export function reconnectDelay(attempt: number): number {
  // Bounded exponential backoff, with a small deterministic jitter to avoid a fleet retrying together.
  const base = Math.min(15000, 750 * 2 ** Math.min(attempt, 5));
  return Math.round(base * (1 + ((attempt * 17) % 5) / 20));
}

export async function withBackoff<T>(
  operation: (attempt: number) => Promise<T>,
  options: {
    attempts?: number;
    delays?: readonly number[];
    shouldRetry?: (error: unknown) => boolean;
    wait?: (ms: number) => Promise<void>;
  } = {},
): Promise<T> {
  const attempts = Math.max(1, options.attempts ?? CONNECT_DELAYS.length);
  const delays = options.delays ?? CONNECT_DELAYS;
  const wait = options.wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  let lastError: unknown;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      return await operation(attempt);
    } catch (error) {
      lastError = error;
      if (attempt + 1 >= attempts || (options.shouldRetry && !options.shouldRetry(error))) throw error;
      await wait(delays[Math.min(attempt, delays.length - 1)] ?? 1000);
    }
  }
  throw lastError;
}
