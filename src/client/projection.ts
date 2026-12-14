import type { z } from "zod";

export class KeepError extends Error {
  constructor(readonly code: "invalid_response" | "invalid_input" | "request_failed" | "configuration" | "disconnected"
    | "host_mapping_missing" | "delivery_policy_missing" | "delivery_policy_denied" | "prod_delivery_policy_denied") {
    super(code);
    this.name = "KeepError";
  }
}

// Never attach the input, parser issues, upstream exception or response to errors.
export function project<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) throw new KeepError("invalid_response");
  return result.data;
}
