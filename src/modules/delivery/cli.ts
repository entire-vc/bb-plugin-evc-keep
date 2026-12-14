import { cliCommand } from "@get-bb/plugin-sdk";
import { KeepError } from "../../client/projection";
import { deliveryDiagnostic } from "./diagnostics";
import { validateDeliveryPolicy } from "./policy";

export const policyCheck = cliCommand({
  summary: "Validate the BB worker's Keep delivery policy",
  options: { generate: { type: "boolean", description: "Print an empty policy template" } },
  async run(input, ctx) {
    if (input.options.generate)
      return { exitCode: 0, stdout: JSON.stringify({ ownership: [], destinations: [] }, null, 2) };
    try {
      await validateDeliveryPolicy(ctx.signal);
      return { exitCode: 0, stdout: "Delivery policy is valid." };
    } catch (error) {
      return { exitCode: 1, stderr: error instanceof KeepError && error.code === "delivery_policy_missing"
        ? deliveryDiagnostic(error) : "Invalid delivery policy. Check the file, permissions, and policy entries." };
    }
  },
});
