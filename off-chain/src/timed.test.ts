import { describe, expect, it } from "vitest";

import { toPlutusData } from "@meshsdk/core-cst";

import {
  encodeTimedDatum,
  getBundledTimedValidator,
  keyHashOfAddressOrHash,
  parseTimedDatum,
  RECLAIM_MARGIN_MS,
  TimedGiftCardContract,
  type TimedGiftDatum,
} from "./timed.js";
import { hasBundledBlueprint, type SettingsRef } from "./contract.js";
import { settingsRefFor } from "./settings.js";

// Offline tests: script parameterisation, datum encode/decode round-trip and
// validity-window math need no wallet or network.
const bundled = hasBundledBlueprint();

const SEED_UTXO = {
  txHash: "0000000000000000000000000000000000000000000000000000000000000000",
  outputIndex: 0,
};

const GIVER = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const RECIPIENT = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const DEADLINE_MS = 1_800_000_000_000;

const DATUM: TimedGiftDatum = {
  seedTxHash: SEED_UTXO.txHash,
  seedOutputIndex: 0,
  tokenName: "hello world",
  giverKeyHash: GIVER,
  recipientKeyHash: RECIPIENT,
  deadlineMs: DEADLINE_MS,
};

function settingsRef(outputIndex: number): SettingsRef {
  return settingsRefFor(
    {
      seedUtxo: { ...SEED_UTXO, outputIndex },
      authKeyHash: "00000000000000000000000000000000000000000000000000000000",
      applyDelay: 0,
    },
    0,
  );
}

function offlineContract(settings: SettingsRef): TimedGiftCardContract {
  return new TimedGiftCardContract({
    // Pure derivation does not touch these; cast for the offline test.
    provider: undefined as never,
    wallet: undefined as never,
    network: "preview",
    settings,
  });
}

/**
 * Serialise Mesh Data to CBOR hex the same way the tx builder does when it
 * attaches an inline datum. Used only to feed `parseTimedDatum`.
 */
function dataToCborHex(data: unknown): string {
  return toPlutusData(data as never).toCbor();
}

describe("Timed gift card off-chain", () => {
  it.runIf(bundled)("bundles the timed_redeem validator from the blueprint", () => {
    expect(getBundledTimedValidator().length).toBeGreaterThan(0);
  });

  it.runIf(bundled)(
    "derives the timed redeem address from the bundled blueprint",
    () => {
      const scripts = offlineContract(settingsRef(0)).getTimedScripts(
        "hello world",
        SEED_UTXO,
      );
      expect(scripts.policyId).toMatch(/^[0-9a-f]{56}$/);
      expect(scripts.timedRedeemAddress.startsWith("addr_test")).toBe(true);
      // The timed address differs from the plain redeem address (different
      // validator), but shares the mint policy.
      expect(scripts.timedRedeemAddress).not.toBe(scripts.redeemAddress);
      expect(scripts.unit).toBe(scripts.policyId + "68656c6c6f20776f726c64");
    },
  );

  it("encodes the datum as Constr 0 with six fields in order", () => {
    const encoded = encodeTimedDatum(DATUM);
    expect(encoded.alternative).toBe(0);
    expect(encoded.fields).toHaveLength(6);
    expect(encoded.fields[2]).toBe("68656c6c6f20776f726c64"); // "hello world"
    expect(encoded.fields[3]).toBe(GIVER);
    expect(encoded.fields[4]).toBe(RECIPIENT);
    expect(encoded.fields[5]).toBe(DEADLINE_MS);
  });

  it("round-trips the datum through CBOR", () => {
    const cbor = dataToCborHex(encodeTimedDatum(DATUM));
    const parsed = parseTimedDatum({
      input: { txHash: "00".repeat(32), outputIndex: 0 },
      output: {
        address: "addr_test1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq",
        amount: [],
        plutusData: cbor,
      },
    });
    expect(parsed).toEqual(DATUM);
  });

  it("accepts a raw key hash and rejects garbage", () => {
    expect(keyHashOfAddressOrHash(RECIPIENT)).toBe(RECIPIENT);
    expect(() => keyHashOfAddressOrHash("not-an-address")).toThrow();
  });

  it("keeps the reclaim margin strictly past the deadline", () => {
    // `validity({ from })` is inclusive, so `from` must be > deadline.
    expect(DEADLINE_MS + RECLAIM_MARGIN_MS).toBeGreaterThan(DEADLINE_MS);
    expect(RECLAIM_MARGIN_MS).toBeGreaterThan(0);
  });
});
