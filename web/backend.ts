// Requests to the local server, and whether it answers at all.

type Listener = (connected: boolean) => void;

let connected = true;
const listeners: Listener[] = [];

export function onConnection(listener: Listener): void {
  listeners.push(listener);
}

function setConnected(next: boolean): void {
  if (next === connected) return;
  connected = next;
  for (const listener of listeners) listener(connected);
}

export class UserFacingError extends Error {}

export const TIMEOUT_WITH_RETRY = 21 * 60_000;
/** Reading a folder of PDFs that are still in iCloud takes a while. A server that is gone fails at once. */
const TIMEOUT = 2 * 60_000;

export async function request<T>(path: string, body?: unknown, method = body === undefined ? "GET" : "POST", timeout = TIMEOUT): Promise<T> {
  const raw = body instanceof Blob;
  let response: Response;
  try {
    response = await fetch(path, {
      method,
      headers: body === undefined || raw ? undefined : { "content-type": "application/json" },
      body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
      signal: AbortSignal.timeout(timeout),
    });
  } catch (error) {
    setConnected(false);
    throw error;
  }
  setConnected(true);
  if (!response.ok) {
    const failure = await response.json().catch(() => null);
    if (typeof failure?.reason === "string") throw new UserFacingError(failure.reason);
    throw new Error(`${method} ${path}: ${response.status}`);
  }
  return (await response.json()) as T;
}

/** Keeps the server alive, and notices within seconds when it comes back. */
export function keepAlive(): void {
  const beat = async () => {
    await request("/api/health").catch(() => {});
    setTimeout(beat, connected ? 60_000 : 5_000);
  };
  void beat();
}
