# Omega bridge protocol (v1)

The contract between the Omega broker engine (the AI Worker, through the `xauusd-omega` Worker) and the
Omega bridge on the owner's MT5 host. Owner decisions of 2026-11-09: "Omega memegang akses broker",
"Bridge di host ini", "Mati sampai Anda aktifkan". See docs/SSOT.md "Omega broker engine"; installing
the bridge: docs/OMEGA_BRIDGE.md.

The bridge only makes outbound requests. Nothing calls the bridge.

## Sync

```
POST https://nexus.cryptophys.work/omega/api/bridge/sync
CF-Access-Client-Id: <the bridge's service token client id>
CF-Access-Client-Secret: <its secret>
Content-Type: application/json
```

- The service token's client id must equal the Omega Worker var `OMEGA_BRIDGE_CLIENT_ID`; otherwise
  403 (`bridge_not_configured` while the var is empty, `forbidden` for any other identity).
- The body is at most 64 KiB. The bridge syncs every 5 seconds (`OMEGA_SYNC_MS`).

### Request body

| Field | Type | Notes |
|---|---|---|
| `bridge_version` | string | e.g. `"1.0.0"` |
| `kid` | string | the first 16 hex characters of sha256(SPKI DER of the bridge's public key) |
| `public_key` | string | the bridge's RSA-3072 public key, SPKI DER, standard base64 |
| `state` | object or null | the executor state below; `null` when the EA has not written one (or it does not parse) |
| `results` | array | the outcome of each intent the EA executed since the last sync |
| `corpus` | object, optional | Corpus Oracle (owner 2026-11-11, docs/RFC_CORPUS_ORACLE.md): `{ "server", "symbol", "timeframe": "M1", "bars": [[t_ms UTC, open, high, low, close, tick_volume, spread], …] }`, the closed M1 bars of `omega/corpus.json` after the server's last `corpus_cursor_ms`, at most 240; cut first when the body is too large. Never a login or an account number. |

`state` (written by `OmegaExecutor.mq5`; the bridge forwards it as is):

```json
{
  "connected": true,
  "server": "Monex-Demo",
  "received_ms": 1794225600000,
  "account": { "trade_mode": "demo", "currency": "USD", "balance": 10000, "equity": 10012.5, "day_start_balance": 10000, "day_realized_pl": 0 },
  "symbol": { "name": "XAUUSD", "digits": 2, "point": 0.01, "tick_size": 0.01, "tick_value": 1, "volume_min": 0.01, "volume_max": 50, "volume_step": 0.01, "stops_level_points": 0, "bid": 4101.0, "ask": 4101.2, "spread_points": 20 },
  "positions": [ { "ticket": 123456789, "side": "BUY", "volume": 0.1, "open_price": 4101.2, "sl": 4096.2, "tp": 4111.2, "profit": 12.5, "intent_id": "open:1794225600000:B", "opened_ms": 1794225610000 } ]
}
```

- `received_ms` is when the EA wrote the state (ms since the epoch, UTC). The engine plans nothing when
  it is older than 60 seconds or `connected` is not `true`.
- `trade_mode` is `demo`, `real` or `contest` (from `ACCOUNT_TRADE_MODE`); anything but `demo` needs the
  owner's `LIVE` arm.
- `positions` are this executor's positions only (its magic number); `intent_id` is the position's
  order comment. At most 50.
- **Never** the account login or number, here or anywhere else the bridge sends or logs.

`results`:

```json
[ { "id": "open:1794225600000:B", "ok": true, "ticket": 123456789, "executed_ms": 1794225610000 },
  { "id": "cl:123456789:opp", "ok": false, "error": "requote", "executed_ms": 1794225611000 } ]
```

`ticket` is the position ticket of an `open`; `error` is the terminal's text for a failure. Results with the id
`ea:del:<ticket>` are the EA's own deletions of its pending limits (OmegaExecutor 1.21+: expiry, maximum life, dead-man
switch), with no intent behind them; from 1.22 an ok one carries the reason in `error` (`expired`, `max_life` or
`dead_man`), which the server shows as the deletion's reason. Every other ok result has no `error`.

How the bridge collects `results` (omega-bridge 1.7.1, owner 2026-11-26: "Ya, bridge saja"; docs/OMEGA_BRIDGE.md
"Results-file race"): it renames `omega/results.txt` only once the file has had no write for 400 ms, reads complete lines
only (a last line without its newline waits), reads the `.done` files of the last 60 s again (an awaited incomplete line
keeps its file for up to 10 minutes) and sends each intent id once (its memory of reported ids: 30 minutes, at most
5000, kept in `$OMEGA_STATE_DIR/reported-results.json`, so a restart re-sends nothing). Should a result arrive twice
anyway, the server applies it only to an intent still `pending`, `sent` or `expired`, and only such a result lifts the
"EA never answered" limit fault: a late line for a done or failed intent changes nothing.

### Response body (200)

```json
{
  "ok": true,
  "intents": [ { "id": "open:1794225600000:B", "kind": "open", "side": "BUY", "volume": 0.1, "sl": 4096.2, "tp": 4111.2, "signal_issued_ms": 1794225600000, "reason": "signal" } ],
  "connection": null,
  "settings_version": 3,
  "corpus_cursor_ms": null,
  "notes": [ { "code": "spread" } ]
}
```

`intents` are every intent still waiting for a result, oldest first:

| `kind` | Fields | The executor |
|---|---|---|
| `open` | `side` (`BUY`/`SELL`), `volume`, `sl`, `tp` | market order on the chart symbol, comment = `id`; since OmegaExecutor 1.23 (SL-D5) refused without a stop loss (`refused: sl_required`) |
| `close` | `ticket` | closes that position if it is its own (magic) |
| `close_all` | — | closes every own position and deletes every own pending order |
| `modify_sltp` | `ticket`, `sl`, `tp` (0 removes the target; see SL-D5 below for the stop) | OmegaExecutor 1.18+: the position's stop and target in one request (the owner's edit from Nexus). Since 1.23 (SL-D5) the levels are snapped to the tick size and checked by `ModifyRefusal` (below); an unchanged pair is ok with `already_set` |
| `place_limit` | `side`, `volume` = `<lot>@<limit price>`, `sl`, `tp`, `ticket` = the expiry (UTC epoch seconds) | OmegaExecutor 1.21+ (docs/RFC_OMEGA_LIMIT_ENTRY.md §9): a pending buy or sell limit with this EA's magic and the intent id as comment; refused without an expiry ahead, through the price (`refused: limit_through_price`: a buy limit at or above the ask, a sell limit at or below the bid, which would fill at once), inside the stops or freeze level, with a stop or target on the wrong side of its own price, on a netting account, or since 1.23 (SL-D5) without a stop loss (`refused: sl_required`). The broker's expiry where the symbol allows one; the EA's own timer deletes it at the expiry in any case (never GTC). The result's ticket is the order's |
| `delete_order` | `ticket` | OmegaExecutor 1.21+: deletes one pending order (this EA's magic, or a `manual:`/`d:` id) |
| `modify_order` | `ticket`, `volume` = the order's new price (0 keeps it), `sl`, `tp` | OmegaExecutor 1.18+: a pending order's price, stop and target; its expiry, time type and stop-limit price stay (the bridge line has no price field, so the price rides in `volume`). Up to 1.23 `sl` and `tp` go to `OrderModify` as sent, with no `ModifyRefusal`: **0 clears that level at the broker**. The AI Worker therefore always sends the order's whole set: a level the owner leaves out is the order's own, an existing stop is never cleared from Nexus (`sl_removal_forbidden`), and a kept level on the wrong side of the new price is refused before anything is queued (`kept_stop_wrong_side`, `kept_target_wrong_side`; #932 F1, `src/omega-hitl.mjs` `checkOrderModify`) |

**SL-D5 (OmegaExecutor 1.23, #756, 2026-12-07): the execution boundary.** The EA checks again what the server already
checks, so a server bug cannot reach the broker:

- `open` and `place_limit` need a stop loss (`refused: sl_required`).
- `modify_sl` and `modify_sltp` snap the new levels to the symbol's tick size and digits, then `ModifyRefusal` refuses,
  in order: removing an existing stop (`refused: sl_removal_forbidden`), moving it further from the price
  (`refused: sl_widening_forbidden`; tighten-only, half a tick of tolerance), a level on the wrong side of the closing
  price (`refused: sl_wrong_side`, `refused: tp_wrong_side`), inside the stops level (`refused: stops_level`), and an
  old or new level inside the freeze level (`refused: freeze_level`). A target of 0 still removes the target.
- `modify_order` is not covered by `ModifyRefusal` (see its row above).

The tighten-only rule has one consequence on the server side: the council's bounded stop loosening (ADR-0020
Amendment 8, `src/omega-engine.mjs` `a8Intent`) is off (`pm_loosen_enabled` false, the default). If it were turned
on, every loosening it sends would end `refused: sl_widening_forbidden` at a 1.23 EA; it would need an EA change first.

Since OmegaExecutor 1.18 (owner 2026-11-19) an intent may act on a position or order without the EA's magic number
only when its id starts with `manual:` (the owner's own edit or close from Nexus) or `d:` (a manual position the owner
delegated to Omega, `src/omega-hitl.mjs`); any other id on such a ticket ends `foreign_magic` as before.

`connection` is one of:

- `null`: nothing to change;
- `{ "version": 4, "server": "Monex-Demo", "envelope": { … } }`: log the terminal in with these
  credentials when `version` is newer than the version the bridge last applied. Since 2026-11-18 (cent
  accounts, bridge 1.4.0) it may carry `"trade_symbol": "GoldOne"`: the account's gold symbol the owner set
  with the connection when it is not on the USD gold list. Not a secret, so it travels beside the envelope. The
  bridge opens that chart first, remembers it for the server and writes it to `MQL5/Files/omega/trade_symbol.txt`,
  which OmegaExecutor 1.17+ may trade under its contract checks (profit currency USD, or USC on a USC account;
  1-100 oz a lot). Absent: the list only; the file is removed;
- `{ "version": 5, "cleared": true }`: the owner disconnected; clear the terminal login when `version` is
  newer than the last applied.

`notes` are the planner's reasons for not trading (for logs only).

`bridge_symbol` in the request (bridge 1.4.0+) also carries `owner_symbol` and, while no `state.json` exists,
`terminal_error`: the terminal journal's last error (e.g. the EA failed to start on a chart symbol the account
lacks), with any run of 5+ digits outside a price replaced by `[account]`, so no account number leaves the host.

`corpus_cursor_ms` is the newest broker minute the AI Worker kept from Omega's active broker, pair and
user (`null` while `CORPUS_ORACLE_MODE` is `off` or the corpus was refused); the bridge then sends only
newer bars.

Errors: 400 `{ "ok": false, "error": … }` for a bad body (e.g. `kid and public_key are required`,
`state_too_large`), 413 above 64 KiB, 502 `sync_failed` when the AI Worker is unreachable (retry with
backoff).

## Feed bridges (F1)

A data-only feed bridge (a second MT5 terminal, `OMEGA_ROLE=feed` in a later bridge release) syncs at
`POST /api/bridge/feed-sync` with its own Access service token (`OMEGA_FEED_CLIENT_ID`). Body: `bridge_id` (1-24
lower-case letters, digits or dashes, the unit's instance name), `kid`, `public_key`, `bridge_version`, `state`
(connected, server, symbol quote; anything else is dropped) and `corpus` (gold M1 bars, the same shape as the executor's).
Response: `{ ok, role: "feed", bridge_id, connection, connection_version, corpus_cursor_ms }`, where `connection` is the
feed's own sealed login (`{ version, server, envelope }`) when it is stored for this key, else null. There is no
`intents` key: a feed is never told to trade. The login is set at `POST /api/feed-connection` (`bridge_id`, `server`,
`envelope` sealed to the feed's kid) and cleared at `DELETE /api/feed-connection` (`bridge_id`, `reason`).

## Intent ids and idempotency

- Ids are deterministic and at most **31 characters** (the MT5 order comment): `open:<issued_ms>:<B|S>`,
  `cl:<ticket>:opp`, `ka:<kill key>`, and a retry of a close or kill appends `:<n>` (1 to 9).
- **The bridge never executes an id twice**, across restarts (the executor keeps `processed.txt`).
- The server marks an intent `sent` the first time it returns it and keeps returning it until a result
  arrives. It marks it `expired` after 2 minutes without a result; a late result still lands. An open is
  never retried; a close or kill that is still needed gets a new attempt id.
- A result line the server never received is reconciled from the terminal's own report, once: an open from the
  open position carrying its id, a stop or target change from the position showing it, and (since 2026-11-25, CA1)
  a `close` from the ticket's closing deal (reason `expert`, at most 5 s after the intent, the whole position, one
  deal one intent; `docs/SSOT.md`, Omega broker engine, Intents). Such a result has `reconciled: true`; a close's also
  `reconciled_from: "ea_deals"` and `deal_ticket`. A done intent is final: a result that arrives later changes
  nothing. Nothing in the bridge or the EA changes.

## The credentials envelope

The Omega page builds it in the owner's browser (`workers/xauusd-omega/public/omega-crypto.js`):

```json
{ "v": 1, "kid": "0123456789abcdef", "wrapped_key": "<base64, 384 bytes>", "iv": "<base64, 12 bytes>", "ciphertext": "<base64>" }
```

- A random 32-byte AES-256-GCM key and 12-byte IV encrypt the UTF-8 JSON
  `{"server": "...", "login": "...", "password": "..."}`; `ciphertext` is the AES-GCM output with its
  16-byte tag **appended** (the WebCrypto format).
- `wrapped_key` is the raw AES key encrypted with RSA-OAEP (SHA-256, MGF1-SHA-256) to the bridge's public
  key. All fields are standard base64 with padding.
- The bridge refuses an envelope whose `kid` is not its own. When the bridge's key changes, the server
  drops the stored envelope (`needs_reentry`) and the owner enters the credentials again.

Opening it in Node:

```js
import { privateDecrypt, createDecipheriv, constants } from "node:crypto";

export function openEnvelope(envelope, privateKey) {
  const aesKey = privateDecrypt({ key: privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" }, Buffer.from(envelope.wrapped_key, "base64"));
  const ct = Buffer.from(envelope.ciphertext, "base64");
  const decipher = createDecipheriv("aes-256-gcm", aesKey, Buffer.from(envelope.iv, "base64"));
  decipher.setAuthTag(ct.subarray(ct.length - 16));
  return JSON.parse(Buffer.concat([decipher.update(ct.subarray(0, ct.length - 16)), decipher.final()]).toString("utf8"));
}
```

`test/omega-broker.test.mjs` proves this round trip against the page's module.
