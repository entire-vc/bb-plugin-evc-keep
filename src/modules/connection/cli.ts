import { cliCommand, type PluginCliCommand, type PluginCliResult } from "@get-bb/plugin-sdk";
import { safeStatus } from "./contracts";
import type { ConnectionEngine } from "./engine";

export function connectionCommands(engine: ConnectionEngine, readOrigin: () => Promise<string | undefined>): Record<string, PluginCliCommand> {
  const run = async (action: (worker: ConnectionEngine) => Promise<unknown>): Promise<PluginCliResult> => {
    try {
      return { exitCode: 0, stdout: JSON.stringify(safeStatus(await action(engine))) };
    } catch { return { exitCode: 1, stderr: "request_failed" }; }
  };
  return {
    login: cliCommand({ summary: "Connect Keep through browser approval",
      description: "Open the returned Keep URL, approve the code, then run bb keep status.",
      options: { url: { type: "string", description: "HTTPS Keep origin, required if unset in settings" } },
      run: (input, ctx) => run(async worker => worker.start({
        origin: input.options.url ?? await readOrigin(), label: "BB",
      }, ctx.signal)),
    }),
    status: cliCommand({ summary: "Show connection status and collect browser approval",
      run: (_input, ctx) => run(worker => worker.poll(ctx.signal)) }),
    logout: cliCommand({ summary: "Revoke this connection and disconnect Keep",
      run: () => run(worker => worker.logout()) }),
  };
}
