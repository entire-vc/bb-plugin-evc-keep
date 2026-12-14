import { KeepError } from "../../client/projection";

// The origin comes from connection settings, never a tool argument or response.
export function consoleApproval(origin: string, candidate: string): string {
  try {
    const base = new URL(origin), url = new URL(candidate);
    if (base.protocol !== "https:" || base.username || base.password ||
        base.pathname !== "/" || base.search || base.hash ||
        url.origin !== base.origin || url.username || url.password || url.search || url.hash ||
        !/^\/console\/approvals\/[A-Za-z0-9-]+$/.test(url.pathname)) throw new Error();
    return url.href;
  } catch { throw new KeepError("invalid_response"); }
}
