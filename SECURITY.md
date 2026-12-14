# Security Policy

Never include secret values or credentials in reports, commits, logs, traces, screenshots, fixtures, snapshots, plugin storage, RPC, tools, UI, or realtime output. Access and refresh tokens, device codes, authorization headers, private keys, and environment dumps are prohibited. Encodings, fingerprints, hashes, and lengths derived from secret values are also prohibited.

The plugin handles explicitly allowlisted metadata. Secret reveal, secret delivery contents, and human authorization of delivery remain outside the plugin. Drop unexpected response fields before exposing or persisting data. Use synthetic data for reproductions, generate canaries inside tests, and never print their values.

## Reporting a Vulnerability

**Do not open a public issue for a suspected security vulnerability.**

Report vulnerabilities privately using [GitHub Security Advisories](https://github.com/entire-vc/bb-plugin-evc-keep/security/advisories/new) or by emailing <support@entire.vc> with `SECURITY` in the subject line.

Include the affected version or commit, metadata-only reproduction steps, and expected behavior. Do not include sensitive data in reports, and do not test against a live Keep instance without the owner's explicit authorization.
