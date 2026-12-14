## What you get

Connect BB to a Keep server to inspect secret metadata, rotation schedules, and delivery status without bringing secret values into BB or agent contexts.

- Track secret inventory, current version labels, expiry dates, and upcoming rotation deadlines in the Keep panel or via `bb keep` CLI commands.
- Bind a BB thread to an enrolled Keep host and runner revision through a browser-confirmed mapping step.
- Request secret delivery to approved env files or MCP configs, poll request state, and trigger non-disclosing carrier verification with agent tools (`keep_list_secrets`, `keep_secret_status`, `keep_request_delivery`, `keep_delivery_status`, `keep_check`).

## How it works

The plugin signs in using OAuth Device Flow and stores the scoped credential in OS secure storage or a restricted headless credential directory. Every delivery and verification operation goes through Keep approval and host policy checks; agents receive metadata, request IDs, and approval links only.

## Requirements

- An external `evc-keep` server reachable over HTTPS with Device Flow enabled.
- Enrolled `keep-runner` instances on target hosts for carrier delivery and verification.
- Node.js 22.19+ and BB 0.50.1 or newer.
