# GiftLock — timed gift cards on Cardano

**Cardano DevX Hackathon · Team: Muse (solo) · Repo: https://github.com/marijuana8041-lab/giftlock**

## Problem
A plain on-chain gift card can be claimed by anyone who finds the UTxO, and
if nobody claims it the funds are locked forever. Real gifts need a named
recipient and an expiry.

## Solution
GiftLock locks ADA in a card for one recipient until a deadline:
- **Before the deadline:** only the recipient (by payment key hash) can redeem.
- **After the deadline:** only the giver can reclaim.
- An admin **Settings** instance (contracts-library) can pause redemptions
  protocol-wide; creating cards is unaffected.

## How it works
- One-shot minting policy: each card has a unique token (parameterised by
  token name + seed UTxO), minted +1 on create and burned -1 on spend —
  uniqueness and single-spend are enforced on-chain.
- `timed_redeem` spending validator (Aiken): checks the burn, the inline
  datum (recipient key hash, giver key hash, POSIX deadline), the correct
  signer for the current time window, and that Settings is unpaused via a
  reference input.
- Off-chain: MeshJS `TimedGiftCardContract` + CLI
  (`create-timed` / `redeem-timed` / `reclaim-timed`), Koios provider
  (no API key) on preprod, Blockfrost/Demeter optional.
- Frontend: Vite + React dApp, CIP-30 wallet, one documented command
  (`just frontend`) against preprod, `.env.example` provided.

## Status (2026-12-13)
- Aiken validator: 16 checks pass, 0 errors; blueprint includes
  `timed_giftcard.timed_redeem.spend`.
- Off-chain: 15 tests pass (1 devnet integration skipped — no Docker/Java
  on the build VM); 6 timed-card vitest tests.
- Frontend builds and smoke-tests clean in headless Chromium.
- **Pending:** preprod deployment. Deploy wallet balance checked
  2026-12-13 via Koios: 0 tADA (address in README), so Settings launch and
  the create/redeem/reclaim rehearsal have not run yet; script addresses
  and policy IDs in README are still marked pending.

## What remains before submission (deadline 2026-12-14 02:00 CST)
1. Fund the preprod deploy wallet from the faucet, run `settings-init`,
   then a create/redeem/reclaim rehearsal; fill script addresses/policy
   IDs into README.
2. Submit the hackathon final form when it is published (link not yet
   posted on the official site as of 2026-12-12 check) — team member
   submits personally.
3. Optional: devnet e2e run on a machine with Docker/Java.

## Why Cardano
eUTxO makes the one-shot token + inline datum pattern natural: the card is
a single UTxO whose datum carries recipient and deadline, and validity
intervals enforce the time windows without an oracle.
