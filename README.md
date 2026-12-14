# Keep plugin for BB

Licensed under Apache-2.0. See CONTRIBUTING.md and SECURITY.md before making changes.

This scaffold registers a Keep navigation panel, thread tab and `bb keep scaffold`.
The host can connect a BB profile to Keep with browser approval. Set the Keep
address in the Connection panel or run `bb keep login --url https://keep.example.org`.
Use `bb keep status` to check the connection and `bb keep logout` to revoke it and
clear its credential.

Requires Node 22.19+, BB 0.50.1+ and SDK 0.6.157. BB supplies the SDK and React
host shims; Zod 4.6.7 is a production dependency. Install the pinned authoring CLI
if `bb` is not already on PATH:

```sh
npm install --prefix .verify/tooling --ignore-scripts bb-app@0.50.1
export PATH="$PWD/.verify/tooling/node_modules/.bin:$PATH"
npm ci
npm run typecheck
npm run build
npm run test:contract
npm run test:leak
npm run test:schema
npm run test:schema:red
npm ls --omit=dev
```

Install a reviewed revision with BB's managed Git installer. Substitute a reachable
repository URL and full revision; the receiving BB server needs read access. Set
`BB_SERVER_URL` explicitly when targeting an isolated instance.

```sh
bb plugin install 'git:https://example.invalid/owner/bb-plugin-evc-keep.git@FULL_SHA' --yes --json
bb keep scaffold
```

The managed installer builds source with production dependencies only. SDK, React,
TypeScript and test packages are not required in the installed dependency tree.
Rollback uses a reviewed revert and the prior reviewed revision.

The BB worker stores one credential per local BB profile in the macOS Keychain
or the Linux Secret Service. For a headless worker, set
`KEEP_BB_CREDENTIAL_DIRECTORY` in the worker environment to an absolute private
directory outside the BB profile, under an existing parent directory. The worker
creates the directory with mode `0700` and uses `0600` files owned by its effective
user. Set this before connecting and keep it consistent across worker restarts.

For `keep_request_delivery`, set `KEEP_BB_DELIVERY_POLICY_FILE` in the BB worker
environment to the absolute path of an administrator-managed JSON file. Place
the file outside BB settings and storage. Its directory must be mode `0700` and
the regular file mode `0600`, both owned by the worker's OS user. Publish policy
updates by atomically replacing the file. The file contains deployment metadata
only. Keep approves delivery and enforces runner policy separately.

Run `bb keep policy-check --generate` to print an empty JSON template. Populate
it with the worker's ownership and destination entries, then run
`bb keep policy-check` to validate the configured file. Validation checks file
ownership, permissions, the JSON schema, duplicate bindings and missing
ownership entries. It reports a status without printing paths or policy contents.

```json
{
  "ownership": [
    { "orgId": "org-a", "hostId": "host-a", "runnerId": "runner-a", "uid": 1000, "gid": 1000 }
  ],
  "destinations": [
    {
      "orgId": "org-a",
      "connectionId": "connection-a",
      "hostId": "host-a",
      "runnerId": "runner-a",
      "secretId": "secret-a",
      "kind": "env-file",
      "path": "/work/app.env",
      "field": "APP_TOKEN"
    }
  ]
}
```

Use the identifiers from the active Keep connection and its confirmed host
mapping. Replace the destination's connection ID after reconnecting. For
`mcp-config`, use the exact dotted JSON field path. For `yaml-scalar`, use a
dotted YAML selector such as `services[name=api].token`. Omit `field` for `file`.
Production deliveries require a dedicated UID and approval by Keep policy.
Each request requires a unique ownership match and a unique destination match.
Missing or invalid policy fails closed before submission.

Module authors own `src/modules/<module>/`. Tests go in its `test/` directory and
mutations in `red.mjs`. Stable scripts cover connection (`test:connect` and
`test:connection`), inventory, delivery, tools, thread and mapping, each with `:red`.
An unimplemented module test exits 2 rather than reporting success or a skip.

Each server exports `setup: ModuleSetup`, receives the `SdkAdapter`, client factory
and `SharedServices`, and returns a CLI command map. Only the root registers
`bb keep`; duplicate subcommands reject setup. `SharedServices` allows TypeScript
module augmentation. Each UI exports `Panel` and `setupApp: AppSetup`, which can
register additional SDK slots without editing the root. Thread panel IDs are
untrusted; delivery must resolve trusted tool context to a host and runner.

Package/scripts/lock/manifest, root entrypoints, shared module interfaces, SDK
adapter, client/schema and scaffold styles belong to the scaffold. Consumer
modules use the adapter for projected RPC, tools, realtime, KV and CLI output.
Schemas strip unknown fields at every object level and exclude value, credential,
fingerprint and length. Approval URLs remain absent until a module validates
their destination. Raw HTTP responses are not retained or logged; upstream
failures become fixed error codes.
