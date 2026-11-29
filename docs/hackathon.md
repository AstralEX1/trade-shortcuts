# Heads Up hackathon submission

Track: Exchanges & Stocks (Bybit).

Trade Shortcuts lets derivatives traders define conditional rules on a phone and see time-sensitive market or position events on Even G2. Review the exact proposed trade and confirm by tap or a short spoken answer; a verified result appears in History. The hosted shared-account demo uses Bybit Testnet only, and the browser Sandbox uses isolated paper data. No custody or financial advice.

- [Public source and setup](../README.md)
- [Hosted G2 judge walkthrough](judge-testing.md#try-on-your-g2)
- [Official Even Hub Simulator (no glasses required)](judge-testing.md#try-in-even-hub-simulator)
- [Browser demo](https://tradeshortcuts.xyz/sandbox/#liquidation)
- [Pitch](https://x.com/AstralEX163/status/2126603447172841705) and [paper demo clip](https://github.com/AstralEX1/trade-shortcuts/blob/43f385f549d7c32e133f1b363bc7e22db40c5472/assets/demo.mp4) (maintainer must verify the submitted video is at most three minutes)
- Optional EHPK: `npm run pack -- --hybrid` builds from the reviewed source with the hosted HTTPS origin; verify the published Beta package ID, version and tester membership separately.

## Submission verification

- [ ] Confirm the public repository and current setup instructions are accessible to a signed-out reviewer.
- [ ] Verify the submitted demo video plays and is no longer than three minutes.
- [ ] Submit the short project description and up to five API feature requests below.
- [ ] Confirm the actual HTTPS relay, current Beta invitation and prepared Testnet account before the hosted judge test.
- [ ] Verify the browser and official simulator walkthroughs separately; simulated evidence is not proof of installed hardware or live Testnet execution.

## Suggested API feature requests

1. Even Hub: a supported background lifecycle/capability for alerts without an active app view, with explicit user permission.
2. Even Hub: simulator support for deterministic microphone streams and permission/lifecycle test cases.
3. Even Hub: explicit confirmation of cancellation and timeouts for asynchronous bridge operations.
4. Bybit: a stable client-supplied reference and reconciliation endpoint for non-order position changes such as margin updates.

The public repository was created on November 24, 2026 and contains no commits dated before November 23. Third-party libraries and APIs predate the event. Disclose any additional pre-existing private work if applicable.
