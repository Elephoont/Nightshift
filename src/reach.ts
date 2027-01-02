// Web requests that get another chance if they never got a connection. Nothing arrived then, so it can't be done twice.

/** How long to wait before each new try. Short, because Discord only waits 3 seconds for some answers. */
const AGAIN = [250, 1_000];

/** What's behind "fetch failed". If it tried several addresses, the first one says enough. */
function causeOf(e: unknown): { code?: string; syscall?: string; message?: string } | null {
  const cause: any = e instanceof Error ? e.cause : null;
  if (!cause || typeof cause !== "object") return null;
  const first = cause.errors?.[0];
  return { code: cause.code ?? first?.code, syscall: cause.syscall ?? first?.syscall, message: cause.message || first?.message };
}

/** Whether it failed before there was a connection, so the other side can't have seen any of it. */
export function neverArrived(e: unknown): boolean {
  const cause = causeOf(e);
  return cause?.code === "UND_ERR_CONNECT_TIMEOUT" || cause?.syscall === "connect" || cause?.syscall === "getaddrinfo";
}

/** The error with what's behind it, because "fetch failed" alone says nothing. */
export function inWords(e: unknown): string {
  const cause = causeOf(e);
  const why = cause?.code ?? cause?.message;
  return `${e instanceof Error ? e.message : String(e)}${why ? ` (${why})` : ""}`;
}

/** Like fetch, but tries again if it couldn't connect. */
export async function reach(url: string, init: RequestInit = {}): Promise<Response> {
  for (let tries = 0; ; tries++) {
    try {
      return await fetch(url, init);
    } catch (e) {
      if (tries >= AGAIN.length || init.signal?.aborted || !neverArrived(e)) throw e;
      await new Promise((r) => setTimeout(r, AGAIN[tries]));
    }
  }
}
