# Deploy Trade Shortcuts

Use one verified commit for the release. When the server changes, release the VPS API before the hosted site and Even Hub package. Use the next available version in `app/app.json` and check the portal before uploading.

## Prepare the release

Export the release commit into a clean directory with `git archive`. From that directory, run `npm ci`, `npm run typecheck`, `npm test`, `npm run build`, and `npm run build:site`. Keep local environment files and databases outside the export. Record the commit and the resulting package SHA-256 for the release.

## VPS

Run one systemd service per account with distinct loopback ports, persistent SQLite directories and `APP_TOKEN` values. Use the VPS's existing unit names, proxy origins and ports. Check the unit's `FragmentPath` and `DropInPaths` with `systemctl show` to find its configuration.

| Service | Configuration |
|---|---|
| Hosted demo | `EXCHANGE=fake`, `PUBLIC_DEMO=1`. The API is anonymous in this fake-only mode; `APP_TOKEN` is not required and no token is built into the phone page. Voice is disabled. |
| Bybit test account | `EXCHANGE=bybit` with the demo or testnet origin and its own keys, plus a private `APP_TOKEN`. Set optional voice credentials for this service only. |

Set each unit's `WorkingDirectory` to its release directory and keep `server/data/` persistent across releases. Use a separate protected `EnvironmentFile` per service and keep `HOST=127.0.0.1`. Configure nginx to terminate TLS at each origin and forward `/api/` to the matching loopback port. Pass through the `Authorization` header and keep the `/api/` prefix.

Take a SQLite backup before starting the new service. Opening the DB versions legacy actions, withdraws pending proposals of those versions and pauses rules that need price-window review. Validate nginx with `nginx -t` before reloading it. After restarting both services, verify the hosted demo's `GET /api/state` succeeds without an `Authorization` header and reports fake data; verify the private testnet endpoint returns 401 without its token and the expected source with it. Voice must be off on the hosted demo. Exercise a pick and confirmation on the demo account. For rollback, stop the affected service and preserve the current DB before restoring the previous release and backup. Reconcile any orders submitted after the backup with the exchange before re-enabling trading.

## Hybrid Lite Testnet pilot

The Hybrid relay is a separate, private service. Do not reuse the public fake API or the legacy server's journal, token or signing credentials. Deployment and exchange writes require approval; the steps below are a preflight, not evidence of a live Hybrid deployment.

- Run one `npm run hybrid:server` process with Node 22.18+ under a dedicated service identity. It binds to `127.0.0.1` on `PERSONAL_PORT` (default 8789). Persist `server/data/hybrid-v2/` with restricted access; keep its journal and owner databases together. Use a protected service environment file for the operator's `DEMO_TESTNET_API_KEY`, `DEMO_TESTNET_API_SECRET` and verified `HYBRID_EGRESS_IP`. Personal secrets must never be configured on the server.
- Terminate TLS at the approved separate HTTPS origin, proxy only to the loopback service, preserve authorization headers, apply source-IP admission limits and bounded bodies/timeouts, and exclude credentials, signatures and bodies from logs. Check the actual proxy configuration and certificate before admitting a tester.
- Begin with `HYBRID_DEMO_TRADING=paused`. This blocks new Demo submissions while allowing readback and reconciliation; it is not a global Personal-write kill switch. Verify pause behavior and unresolved execution recovery on a disposable fixture before an approved rollout. For a full trading halt, stop new admissions/dispatch and preserve the journal, then reconcile every possibly sent order before resuming.
- Take consistent SQLite backups using a supported backup mechanism or a quiesced service, including every owner database. Test restore in isolation. Never start two writers for the same exchange account, delete unresolved rows, or roll back to a stale journal without reconciling orders submitted since the backup.
- Build the exact Hybrid package with `npm run pack -- --hybrid https://your-approved-relay.example /tmp/trade-shortcuts-hybrid.ehpk`; record its digest and confirm its single network permission. A placeholder build verifies packaging only. Follow the [release preflight](hybrid-lite-plan.md#release-preflight) and [judge rehearsal](judge-testing.md#hybrid-lite-testnet-rehearsal). Physical and authenticated Hybrid evidence remains required before release; Mainnet is out of scope.

## Web and Even Hub (legacy/paper)

1. From the clean export, build the hosted phone app for `/phone/` alongside the landing and sandbox.
   ```sh
   env -u VITE_APP_TOKEN VITE_TRADE_SHORTCUTS_BACKEND_ORIGIN="$DEMO_HTTPS_ORIGIN" \
     npm run build -- --base=/phone/ --outDir="$PWD/site/landing/phone"
   ```
2. Deploy `site/landing/` to the Vercel site project. Verify `/phone/` can connect to the hosted paper API without a token and `/sandbox/` can run a paper scenario on its own.
3. From the same clean export, run `npm run pack -- "$DEMO_HTTPS_ORIGIN" "$TESTNET_HTTPS_ORIGIN" "trade-shortcuts-$BUILD_VERSION.ehpk"`. The first origin is the default. The packer clears build-time app credentials for device builds. Check version, allowed origins and the digest before handing it to the portal owner.
4. Promote the uploaded version to Beta and verify that testers are Active. Follow the [store and device checklist](store-listing.md) before submitting for public review.
