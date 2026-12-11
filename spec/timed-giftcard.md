# GiftLock — timed gift card protocol

> GiftLock extends the [gift-card protocol](giftcard.md) with a recipient, a
> deadline, and a giver reclaim. The minting policy is unchanged (one unique
> token per gift card, burned on spend); only the spending validator is new.

## Overview

A **giver** locks assets at the `timed_redeem` script address together with a
unique **gift-card token** and an inline datum naming a **recipient** and a
**deadline**. Before the deadline, only the recipient can redeem the gift.
After the deadline, only the giver can reclaim it. An **admin** can pause
the protocol through the same Settings instance as the plain gift card: while
`pause_protocol` is `True`, neither path can release funds.

## Actors

| Actor     | Role                                                                 |
|-----------|----------------------------------------------------------------------|
| Giver     | Creates the timed gift card; reclaims it after the deadline if unclaimed. |
| Recipient | The only party that can redeem the gift, and only before the deadline. |
| Admin     | Owns the Settings instance: launches it and proposes/applies `pause_protocol`. |

## Assets

- **Gift-card token**: same as the plain gift card — a single native token
  under the `gift_card` minting policy, parameterised by `token_name` and
  the seed UTxO.
- **Gift**: the assets (typically lovelace) locked at the `timed_redeem`
  script address next to the token.

## Validators

### `gift_card` (minting policy)

Unchanged from the plain gift card. `Mint` requires spending the seed UTxO
and minting exactly `+1` of `token_name`; `Burn` burns exactly `-1`.

### `timed_redeem` (spending validator)

Parameters:
- `token_name: ByteArray`: the gift-card token's asset name.
- `policy_id: ByteArray`: the `gift_card` policy id for this gift card.
- `settings_policy: PolicyId`: the policy id of the settings NFT.
- `settings_token_name: AssetName`: the asset name of the settings NFT.

Datum (inline): `TimedGiftDatum` — a Constr 0 with six fields, in order:
`seed_tx_hash`, `seed_output_index`, `token_name`, `giver`,
`recipient`, `deadline` (POSIX ms). The first three re-derive the gift-card
policy id and scripts from the UTxO, exactly as the plain gift card does.

Redeemer: `TimedAction = Redeem | Reclaim` (`Redeem` = constructor 0,
`Reclaim` = constructor 1).

Rules. Both paths require: the Settings UTxO (reference input) has
`pause_protocol == False`, and the transaction burns exactly `-1` of
`token_name` under `policy_id` and nothing else under that policy.

| Redeemer  | Must hold                                                                 |
|-----------|-----------------------------------------------------------------------------|
| `Redeem`  | `recipient` is among `tx.extra_signatories`, and `tx.validity_range` lies entirely before `deadline`. |
| `Reclaim` | `giver` is among `tx.extra_signatories`, and `tx.validity_range` lies entirely after `deadline`. |

Notes on the time checks: validity ranges are semi-open in Plutus V3, so
a redeem with `invalid_hereafter == deadline` is entirely before it, while
a reclaim must start strictly after the deadline — the off-chain code adds
a 60 s margin (`RECLAIM_MARGIN_MS`) to the inclusive `from` bound.

## Transactions

### Create (timed)

| | |
|---|---|
| Inputs  | The giver's seed UTxO (`utxo_ref`), plus any funding UTxOs. |
| Mint    | `+1` `token_name` under `gift_card(token_name, utxo_ref)`, redeemer `Mint`. |
| Outputs | The gift **and** the token, locked at the address of `timed_redeem(token_name, policy_id)` with the inline `TimedGiftDatum`. |

### Redeem (timed)

| | |
|---|---|
| Inputs  | The UTxO locked at the `timed_redeem` address (it carries the token). |
| Reference inputs | The Settings UTxO (it carries the settings NFT). |
| Mint    | `-1` `token_name` under the same policy, redeemer `Burn`. |
| Validity range | Entirely before `deadline` (off-chain: `until == deadline`). |
| Required signers | The recipient's key hash. |
| Outputs | The released gift to the redeemer's address. |

### Reclaim (timed)

Same as redeem, except: redeemer `Reclaim`, validity range entirely after
`deadline` (off-chain: `from == deadline + 60 s`), required signer is the
giver's key hash, and the released gift returns to the giver.

## Invariants

1. **Uniqueness.** Same as the plain gift card.
2. **Funds move only by redemption or reclaim.** Value at the
   `timed_redeem` address leaves only in a transaction that burns that gift
   card's token.
3. **Burn exactly once.** A redemption or reclaim burns exactly one token.
4. **Isolation.** Each timed gift card's policy is parameterised by its own
   seed.
5. **Pause.** While `pause_protocol` is `True`, no value leaves any
   `timed_redeem` address.
6. **Recipient-only before the deadline.** No one but the recipient can
   redeem while the gift is claimable.
7. **Giver-only after the deadline.** No one but the giver can reclaim once
   the gift has expired; the recipient cannot redeem late.

## Implementation

- Validator + tests: `on-chain/validators/timed_giftcard.ak` (9 checks).
- Transactions: `off-chain/src/timed.ts` (`TimedGiftCardContract`),
  CLI: `create-timed` / `redeem-timed` / `reclaim-timed`.
- Compiled validator: `blueprint/plutus.json` (`timed_redeem.spend`).
- Frontend: `frontend/` (Vite + React + MeshJS, `just frontend`).
