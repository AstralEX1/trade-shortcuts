# Try Trade Shortcuts

## Try on your G2

**Bybit Testnet via the Trade Shortcuts hosted server.** No local server, QR, API credentials or real funds are required for the shared-account demo.

1. Accept the maintainer's Even Hub Beta invitation using the account signed in on your phone. Install **Trade Shortcuts** from **Me → Beta tester** and open it from the G2 menu.
2. Select **Try Demo**. The lens lists the shared account's open positions; swipe to select, tap for details, and double tap to return to the list. On the phone, tap **Review close on G2** when the prepared BTCUSDT position is available.
3. Check the exact action and quantity on the glasses. Swipe down from **Dismiss** and tap once, or say **yes** if voice is available. A spoken yes has a cancellable five-second countdown; say no or use a gesture to cancel.
4. The same card shows the execution status and returns automatically without another OK. Open **History → Order details** to see the order reference and compare it with Bybit Testnet.

Acknowledged is not filled. If the outcome is unknown, do not retry; ask the maintainer to reconcile. If no BTCUSDT position is open, other positions can still be viewed, but the shared close action is unavailable. Ask the maintainer to prepare BTCUSDT for the close trial. The shared account is operated one guest at a time. Personal Testnet users may instead connect their own disposable Testnet API key; Mainnet is disabled.

**Availability:** the hosted HTTPS relay is `https://hybrid.31-77-204-20.sslip.io`. The maintainer must provide the current Hybrid Beta invitation and qualify the shared Testnet account before this path can be used. Physical G2/R1, installed mobile and authenticated Testnet execution are not independently qualified by automated tests. [Even Hub Beta testing](https://hub.evenrealities.com/docs/test/beta-testing).

## Try in browser

[Open the Sandbox](https://tradeshortcuts.xyz/sandbox/#liquidation), select **Liquidation alert → Play**, then **Down → Click** to confirm **Close 50%**. The simulated lens displays **Closed 0.025 BTC** in the same card; check History. **Start over** resets the isolated paper account. No keys or funds.

## Try in Even Hub Simulator

With Node.js 22.18+ installed, clone the repository and launch Hybrid Testnet:

```sh
git clone --depth 1 https://github.com/AstralEX1/trade-shortcuts.git && cd trade-shortcuts
npm run demo
```

The command installs dependencies if needed and starts the simulator with a local development proxy to the hosted HTTPS relay (`https://hybrid.31-77-204-20.sslip.io`). For a local relay use `npm run demo -- --local` (Try Demo requires protected operator Testnet credentials in the local server environment). In the simulator **Browser** window choose **Connect Bybit Testnet** with a disposable Testnet API key and secret, or **Try Demo** for the shared server account. No Paper mode is selected automatically. The **Glasses Display** first shows connection guidance, then the positions list. Shared Demo positions are read-only except for the existing bounded BTC close review; prepare positions in Bybit Testnet before the trial. No positions are opened automatically. Keep the simulator **Browser** window active during connection and review. If Try Demo reports a network or stale-data error, check the connection and automatic device time, then retry. Stop the demo with Ctrl+C before restarting.

If the approved relay or Testnet account is unavailable, use the isolated paper walkthrough rather than the live judge path. For the offline exchange walkthrough, explicitly run `npm run demo -- --paper`. It starts with three simulated positions (BTC, ETH, SOL). Use **Down → Click** on the BTC liquidation alert, and check the result in Glasses Display and phone History. [Even Hub Simulator](https://hub.evenrealities.com/docs/test/simulator)

## Developer fallback (paper only)

The local QR is optional and is not the hosted judge path.

## Local QR on your own G2

You need a phone paired with your G2, a computer with [Node.js 22.18+](https://nodejs.org/) and Git, and a trusted private Wi-Fi network shared by the phone and computer. Sign in to [Even Hub](https://hub.evenrealities.com/login) with the same account as on your phone, then fully quit and reopen the Even Realities app to enable its developer section. [Even Realities setup guide](https://hub.evenrealities.com/docs/get-started/quickstart)

**1. Run this in a terminal**

```sh
git clone --depth 1 https://github.com/AstralEX1/trade-shortcuts.git && cd trade-shortcuts && npm run demo -- --qr
```

Already cloned? Run `npm run demo -- --qr` in your checkout. The command installs dependencies on the first run and prints a QR code. The demo starts with a fresh paper account and needs no Bybit account, keys, or token entry.

**2. Scan and try a paper trade**

In the **Even Realities** app, open **Even Hub → Developer section → Scan QR** and scan the terminal QR. Keep the Even app and terminal open. When the **BTC long** liquidation alert appears, swipe down from **Dismiss** to **Close 50%**, then tap. The lens should show **Closed 0.025 BTC** in the same frame, then return automatically without another tap. The fill should appear in **History** on the phone.

The alert first appears about 30 seconds after the demo starts and can reopen while the condition holds. Press **Ctrl+C** to stop. Run `npm run demo -- --qr` again for a fresh account.

If the phone can't open the QR, check the two devices are on the same private Wi-Fi and allow the Even app local network access if prompted. With multiple network connections, run `npm run demo -- --qr YOUR_WIFI_IP` using the computer's Wi-Fi IPv4 address. This developer preview is open to devices that can reach the demo on your network while the command runs. [Even Hub local testing](https://hub.evenrealities.com/docs/test/local-testing)

## Maintainer

[Hosted relay deployment and preparation](deployment.md). [Verification commands](#verify-the-software).

## Verify the software

```sh
npm ci
npm run typecheck
npm test
npm run build
npm run build:site
npm run pack -- --hybrid /tmp/trade-shortcuts-hybrid.ehpk
```

Automated tests are not proof of installed-device or authenticated exchange behavior.
