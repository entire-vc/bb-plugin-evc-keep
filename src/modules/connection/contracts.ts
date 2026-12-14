import { z } from "zod";
import { KeepError, project } from "../../client/projection";

const code = z.string().regex(/^[A-Z0-9 -]{1,64}$/);
export const scope = z.string().regex(/^(org|ws|proj|user):[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
export const connectionStatus = z.object({
  status: z.enum(["disconnected", "pending", "slow_down", "connected", "denied", "expired", "request_failed"]),
  origin: z.string().url().optional(), user_code: code.optional(),
  verification_uri: z.string().url().optional(),
  org_id: z.uuid().optional(), scope: scope.optional(), expires_at: z.iso.datetime({ offset: true }).optional(),
});
export type ConnectionStatus = z.infer<typeof connectionStatus>;
export const startInput = z.object({
  origin: z.string(),
  label: z.string().min(1).max(64).refine(value => !/[\p{C}\p{Zl}\p{Zp}\p{Zs}]/u.test(value.replaceAll(" ", ""))),
}).strict();
export const emptyInput = z.object({}).strict();
export const connectionRpc = {
  connectionStart: { input: startInput, output: connectionStatus },
  connectionPoll: { input: emptyInput, output: connectionStatus },
  connectionStatus: { input: emptyInput, output: connectionStatus },
  connectionLogout: { input: emptyInput, output: connectionStatus },
};

export function checkedOrigin(value: string): string {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash || url.pathname !== "/")
      throw new Error();
    return url.origin;
  } catch { throw new KeepError("configuration"); }
}
export function checkedBrowserUri(value: string, origin: string, userCode?: string): string {
  try {
    const url = new URL(value);
    if (url.origin !== origin || url.username || url.password || url.hash || url.pathname !== "/console/connect"
      || (userCode === undefined ? url.search !== "" :
        url.searchParams.size !== 1 || url.searchParams.get("code") !== userCode)) throw new Error();
    return url.href;
  } catch { throw new KeepError("invalid_response"); }
}
export const safeStatus = (input: unknown): ConnectionStatus => project(connectionStatus, input);
