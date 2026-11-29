# Trade Shortcuts

Trading alerts and order confirmations for [Even Realities G2](https://www.evenrealities.com/). Build a shortcut on your phone; review the exact action on your glasses before anything is sent.

**[Try the browser demo](https://tradeshortcuts.xyz/sandbox/#liquidation)** · **[Try on your G2 — Bybit Testnet](docs/judge-testing.md#try-on-your-g2)** · **[Try in Even Hub Simulator](docs/judge-testing.md#try-in-even-hub-simulator)** · [Website](https://tradeshortcuts.xyz/) · [Pitch](https://x.com/AstralEX163/status/2126603447172841705)

## Try it

| Testing option | What you can test | Get started |
| --- | --- | --- |
| **Even Realities G2** | Trading alerts and order confirmations on physical glasses via Bybit Testnet. | [G2 walkthrough](docs/judge-testing.md#try-on-your-g2) |
| **Even Hub Simulator** | The glasses and phone experience on your computer, with a personal or shared Bybit Testnet account. | [Simulator setup](docs/judge-testing.md#try-in-even-hub-simulator) |
| **Browser demo** | An interactive liquidation alert and trade confirmation on a simulated lens. | [Open demo](https://tradeshortcuts.xyz/sandbox/#liquidation) |
| **Phone app** | Shortcut creation, rule editing and execution history in paper mode. | [Open phone app](https://tradeshortcuts.xyz/phone/) |

For the browser demo, select **Liquidation alert → Play**, then **Down → Click** to confirm **Close 50%**.

For G2 testing, use the current Hybrid Beta invitation and hosted server. Offline simulator and local QR options are covered in the [testing guide](docs/judge-testing.md).

## Product

- Create rules from templates or combine conditions and actions.
- Monitor positions and receive market, order and risk alerts.
- Review proposed trades on the lens; confirm or dismiss.
- View execution results in History.

<table>
<tr><th>Shortcuts</th><th>Rule editor</th><th>History</th></tr>
<tr>
<td><img src="https://raw.githubusercontent.com/AstralEX1/trade-shortcuts/43f385f549d7c32e133f1b363bc7e22db40c5472/assets/phone-shortcuts.png" width="190" alt="Shortcut list"></td>
<td><img src="https://raw.githubusercontent.com/AstralEX1/trade-shortcuts/43f385f549d7c32e133f1b363bc7e22db40c5472/assets/phone-editor.png" width="190" alt="Rule editor"></td>
<td><img src="https://raw.githubusercontent.com/AstralEX1/trade-shortcuts/43f385f549d7c32e133f1b363bc7e22db40c5472/assets/phone-history.png" width="190" alt="Execution history"></td>
</tr>
<tr><td colspan="3" align="center"><img src="https://raw.githubusercontent.com/AstralEX1/trade-shortcuts/43f385f549d7c32e133f1b363bc7e22db40c5472/assets/lens-alert.jpg" width="376" alt="G2 liquidation alert"> <img src="https://raw.githubusercontent.com/AstralEX1/trade-shortcuts/43f385f549d7c32e133f1b363bc7e22db40c5472/assets/lens-fill.jpg" width="376" alt="G2 paper fill"></td></tr>
</table>

Screens from the existing phone and Even Hub paper-simulator experience. [Demo clip](https://github.com/AstralEX1/trade-shortcuts/blob/43f385f549d7c32e133f1b363bc7e22db40c5472/assets/demo.mp4).

## Architecture

![Trade Shortcuts Hybrid Lite architecture: Even G2, phone-local signing, Cloud rule engine and Bybit Testnet](https://raw.githubusercontent.com/AstralEX1/trade-shortcuts/43f385f549d7c32e133f1b363bc7e22db40c5472/assets/hybrid-lite.svg)

The Hybrid Testnet architecture keeps the Personal API secret on the phone. Cloud processes account and market data, evaluates rules, relays signed requests and records execution evidence. Every trade requires explicit confirmation; Demo uses a separate operator-owned Testnet key. The paper browser demo is isolated and simulated.

| Mode | Availability |
| --- | --- |
| Browser / local paper demo | Full paper walkthrough; no exchange writes |
| Personal Testnet | Original 13 conditions, 10 actions and 12 templates; USDT linear derivatives, UTA 2.0 cross/isolated; local signing |
| Try Demo | Shared operator-prepared Testnet position, separate guest history |

Personal uses the original rule engine, editor, proposal review and History. Demo remains a bounded shared-account close trial. Monitoring requires a foreground signer; voice confirmation is available in Hybrid when the relay has `OPENAI_API_KEY` configured and voice is not explicitly disabled; actual audio and installed-device behavior still require qualification. The hosted judge path uses the maintainer's HTTPS relay and Hybrid Beta package. Automated fixture tests do not qualify physical G2/R1, installed iOS/Android or authenticated live Testnet execution. Mainnet is disabled. [Hosted relay deployment](docs/deployment.md).

## Stack

Even Hub SDK · TypeScript · Node.js · SQLite · Vite · React / Base UI.

Built for the [Heads Up Hackathon](https://dorahacks.io/hackathon/even-realities/detail), Exchanges & Stocks track (Bybit). [Submission checklist](docs/hackathon.md). Demo video: [pitch](https://x.com/AstralEX163/status/2126603447172841705) / [paper demo clip](https://github.com/AstralEX1/trade-shortcuts/blob/43f385f549d7c32e133f1b363bc7e22db40c5472/assets/demo.mp4). The public Git history records no commits before November 23, 2026; third-party SDKs and libraries pre-existed the event. No funds are held by Trade Shortcuts.

[MIT License](LICENSE) · [Privacy policy](https://tradeshortcuts.xyz/privacy.html)
