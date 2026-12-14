import { KeepError } from "../../client/projection";

export function deliveryDiagnostic(error: unknown): string {
  if (error instanceof KeepError) {
    switch (error.code) {
      case "host_mapping_missing":
        return "No confirmed Keep host mapping. Ask an administrator to map this host in Keep.";
      case "delivery_policy_missing":
        return "Set KEEP_BB_DELIVERY_POLICY_FILE for the BB worker and run bb keep policy-check.";
      case "delivery_policy_denied":
        return "Keep policy denied delivery. Ask an administrator to check the runner policy.";
      case "prod_delivery_policy_denied":
        return "Keep policy denied production delivery. Use a runner with a dedicated UID and check its Keep policy.";
    }
  }
  return "request_failed";
}
