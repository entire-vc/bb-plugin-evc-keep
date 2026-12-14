import type { BbPluginApi, PluginAgentToolContext, PluginCliResult } from "@get-bb/plugin-sdk";
import type { z } from "zod";
import { project, KeepError } from "./client/projection";

export class SdkAdapter {
  constructor(private readonly bb: BbPluginApi) {}
  rpc<I, O>(name: string, input: z.ZodType<I>, output: z.ZodType<O>, run: (input: I, signal?: AbortSignal) => Promise<unknown>) {
    this.bb.rpc.register({ [name]: { input, output } }, { [name]: async (value, ctx) => {
      try { return project(output, await run(value as I, ctx.experimental_signal)); }
      catch { throw new KeepError("request_failed"); }
    } });
  }
  tool<I, O>(name: string, description: string, input: z.ZodType<I>, output: z.ZodType<O>, run: (input: I, ctx: PluginAgentToolContext) => Promise<unknown>) {
    this.bb.agents.registerTool({ name, description, parameters: input, execute: async (value, ctx) => {
      try { return JSON.stringify(project(output, await run(value, ctx))); }
      catch { return { isError: true, content: [{ type: "text", text: "request_failed" }] }; }
    } });
  }
  publish<T>(channel: string, schema: z.ZodType<T>, value: unknown) {
    this.bb.realtime.publish(channel, project(schema, value) as never);
  }
  store<T>(key: string, schema: z.ZodType<T>, value: unknown) {
    return this.bb.storage.kv.set(key, project(schema, value) as never);
  }
  cli<T>(schema: z.ZodType<T>, value: unknown): PluginCliResult {
    return { exitCode: 0, stdout: JSON.stringify(project(schema, value)) };
  }
  log(event: "loaded" | "request_failed") { this.bb.log.info(event); }
}
