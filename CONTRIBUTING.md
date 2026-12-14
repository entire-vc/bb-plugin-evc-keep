# Contributing

Submit changes through merge requests. Keep tests and fixtures synthetic.

Never commit or expose secret values, credentials, access or refresh tokens, device codes, authorization headers, private keys, or environment dumps. This prohibition applies to source, examples, fixtures, snapshots, test output, logs, traces, issue reports, screenshots, plugin RPC, tools, UI, realtime messages and local storage. Do not include fingerprints, hashes, lengths or encoded representations derived from a secret value.

Keep secret delivery and reveal operations outside the plugin. Use explicit allowlists for metadata projections; discard unexpected fields before exposing or storing a response. Never log HTTP bodies or authorization headers. Generate synthetic canaries inside tests and report only pass/fail, never the canary itself.

Do not add a default Keep address. Refer to SECURITY.md for reporting requirements.
