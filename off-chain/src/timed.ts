import {
  applyParamsToScript,
  BuiltTx,
  deserializeAddress,
  deserializeDatum,
  guard,
  mConStr0,
  mConStr1,
  mint,
  output,
  referenceInput,
  resolveScriptHash,
  spend,
  stringToHex,
  UTxO,
  validity,
} from "@meshsdk/core";

import {
  bundledBlueprint,
  type Blueprint,
  findValidator,
  findSettingsUtxo,
  type GiftCardContractInput,
  type GiftCardScripts,
  GiftCardContract,
  LANGUAGE_VERSION,
} from "./contract.js";

// Timed gift cards (GiftLock): the same one-shot `gift_card` minting policy
// as the plain gift card, but the locked funds leave through the
// `timed_redeem` spending validator, which enforces a recipient, a deadline,
// and a giver reclaim — see on-chain/validators/timed_giftcard.ak and
// spec/timed-giftcard.md.
//
//   - Redeem: only the datum's `recipient` may spend, and only while the
//     transaction's validity range lies entirely before `deadline`.
//   - Reclaim: only the datum's `giver` may spend, and only once the
//     transaction's validity range lies entirely after `deadline`.
//
// Both paths also require the Settings instance to be unpaused and burn
// exactly one gift-card token, exactly like the plain `redeem` validator.

/** The inline datum locked with a timed gift card (Constr 0, 6 fields). */
export type TimedGiftDatum = {
  /** Seed UTxO tx hash (hex) that parameterises the mint policy. */
  seedTxHash: string;
  /** Seed UTxO output index. */
  seedOutputIndex: number;
  /** Gift-card token name (plain text; hex-encoded on chain). */
  tokenName: string;
  /** Giver's payment key hash (56 hex chars). */
  giverKeyHash: string;
  /** Recipient's payment key hash (56 hex chars). */
  recipientKeyHash: string;
  /** Deadline as POSIX time in milliseconds. */
  deadlineMs: number;
};

/** The parameterised scripts and derived identifiers for a timed gift card. */
export type TimedGiftCardScripts = GiftCardScripts & {
  /** Compiled code of the parameterised `timed_redeem` spend script. */
  timedRedeemScript: string;
  /** Address of the parameterised `timed_redeem` spend script. */
  timedRedeemAddress: string;
};

/** The compiled `timed_redeem` spend validator from a blueprint. */
export function getTimedValidator(blueprint: Blueprint): string {
  return findValidator(blueprint, "timed_redeem.spend");
}

/** The bundled `timed_redeem` validator. Throws if none was bundled. */
export function getBundledTimedValidator(): string {
  if (bundledBlueprint === null) {
    throw new Error(
      "No blueprint was bundled into this build. Build the on-chain component " +
        "(its `just build` writes ../blueprint/plutus.json), then run the " +
        "off-chain `just build`.",
    );
  }
  return getTimedValidator(bundledBlueprint);
}

/**
 * Encode a timed gift-card datum as Mesh Data: Constr 0 with the six fields
 * in the order the on-chain `TimedGiftDatum` declares them. Hex strings are
 * encoded as byte strings; the deadline is an integer (POSIX ms).
 */
export function encodeTimedDatum(datum: TimedGiftDatum) {
  return mConStr0([
    datum.seedTxHash,
    datum.seedOutputIndex,
    stringToHex(datum.tokenName),
    datum.giverKeyHash,
    datum.recipientKeyHash,
    datum.deadlineMs,
  ]);
}

/**
 * Decode a timed gift-card datum from a UTxO's inline datum CBOR. Throws if
 * the datum is absent or malformed.
 */
export function parseTimedDatum(utxo: UTxO): TimedGiftDatum {
  if (utxo.output.plutusData === undefined) {
    throw new Error("UTxO has no inline datum; not a timed gift card.");
  }
  const decoded = deserializeDatum<{
    constructor: number | bigint;
    fields: unknown[];
  }>(utxo.output.plutusData);
  if (Number(decoded.constructor) !== 0 || decoded.fields.length !== 6) {
    throw new Error(
      `Unexpected timed datum shape: constructor ${decoded.constructor} with ` +
        `${decoded.fields.length} fields (expected Constr 0 with 6).`,
    );
  }
  const [seedTxHash, seedOutputIndex, tokenName, giver, recipient, deadline] =
    decoded.fields as [
      { bytes: string },
      { int: bigint },
      { bytes: string },
      { bytes: string },
      { bytes: string },
      { int: bigint },
    ];
  return {
    seedTxHash: seedTxHash.bytes,
    seedOutputIndex: Number(seedOutputIndex.int),
    tokenName: Buffer.from(tokenName.bytes, "hex").toString("utf8"),
    giverKeyHash: giver.bytes,
    recipientKeyHash: recipient.bytes,
    deadlineMs: Number(deadline.int),
  };
}

/** Payment key hash of a bech32 address (its payment credential). */
export function keyHashOfAddress(address: string): string {
  const { pubKeyHash } = deserializeAddress(address);
  if (pubKeyHash === undefined) {
    throw new Error(`Address ${address} has no payment key hash.`);
  }
  return pubKeyHash;
}

/** Accept a bech32 address or a raw 56-hex key hash; return the key hash. */
export function keyHashOfAddressOrHash(value: string): string {
  if (/^[0-9a-fA-F]{56}$/.test(value)) return value.toLowerCase();
  return keyHashOfAddress(value);
}

/**
 * The validity-range safety margin (ms) for reclaim: the on-chain check
 * requires the range to start strictly after the deadline, and Mesh's
 * `validity({ from })` bound is inclusive, so `from` must be past the
 * deadline. One minute also absorbs slot conversion rounding.
 */
export const RECLAIM_MARGIN_MS = 60_000;

export class TimedGiftCardContract extends GiftCardContract {
  private readonly timedRedeemCompiledCode: string;

  constructor(input: GiftCardContractInput) {
    super(input);
    this.timedRedeemCompiledCode = getBundledTimedValidator();
  }

  /** Apply the parameters to the `timed_redeem` spend script. */
  private timedRedeemCbor(tokenNameHex: string, policyId: string): string {
    return applyParamsToScript(this.timedRedeemCompiledCode, [
      tokenNameHex,
      policyId,
      this.settings.policyId,
      this.settings.tokenName,
    ]);
  }

  /**
   * Derive the parameterised scripts, policy id, and both script addresses
   * for a timed gift card seeded by `seedUtxo`. Pure: no wallet or network
   * access.
   */
  getTimedScripts(
    tokenName: string,
    seedUtxo: { txHash: string; outputIndex: number },
  ): TimedGiftCardScripts {
    const base = this.getScripts(tokenName, seedUtxo);
    const tokenNameHex = stringToHex(tokenName);
    const timedRedeemScript = this.timedRedeemCbor(tokenNameHex, base.policyId);
    return {
      ...base,
      timedRedeemScript,
      timedRedeemAddress: this.builder.scriptAddress({
        code: timedRedeemScript,
        version: LANGUAGE_VERSION,
      }),
    };
  }

  /**
   * Build a transaction that mints a unique gift-card token and locks
   * `giftValue` at the `timed_redeem` script address with a timed datum.
   * The giver is the wallet: its payment key hash goes into the datum, and
   * it pays for and signs the transaction. Returns the built, UNSIGNED
   * transaction.
   */
  createTimedGiftCard = async (
    tokenName: string,
    giftValue: { lovelace?: bigint } & Record<string, bigint>,
    recipientKeyHash: string,
    deadlineMs: number,
  ): Promise<BuiltTx> => {
    const { utxos } = await this.builder.readPayer(this.wallet);
    const seed = utxos[0];
    if (seed === undefined) throw new Error("No UTxOs found in wallet");
    if (!/^[0-9a-fA-F]{56}$/.test(recipientKeyHash)) {
      throw new Error(
        `recipientKeyHash must be a 56-hex payment key hash, got: ${recipientKeyHash}`,
      );
    }
    if (deadlineMs <= Date.now()) {
      throw new Error("deadline must be in the future (POSIX ms).");
    }
    const giverKeyHash = keyHashOfAddress(await this.wallet.getChangeAddress());
    const tokenNameHex = stringToHex(tokenName);
    const { timedRedeemAddress, unit } = this.getTimedScripts(tokenName, seed);
    const datum: TimedGiftDatum = {
      seedTxHash: seed.txHash,
      seedOutputIndex: seed.outputIndex,
      tokenName,
      giverKeyHash,
      recipientKeyHash: recipientKeyHash.toLowerCase(),
      deadlineMs,
    };

    return this.builder.build(
      [
        spend.pubKey({ utxo: seed, label: "seed" }),
        mint.plutus({
          script: {
            code: this.giftCardCbor(tokenNameHex, seed.txHash, seed.outputIndex),
            version: LANGUAGE_VERSION,
          },
          redeemer: { data: mConStr0([]) },
          assets: { [tokenNameHex]: 1n },
        }),
        output({
          address: timedRedeemAddress,
          value: { ...giftValue, [unit]: 1n },
          datum: { type: "inline", data: encodeTimedDatum(datum) },
          label: "timedGiftCard",
        }),
      ],
      { payer: this.wallet },
    );
  };

  /** Shared spend path for redeem (Constr 0) and reclaim (Constr 1). */
  private spendTimedGiftCard = async (
    giftCardUtxo: UTxO,
    action: "redeem" | "reclaim",
  ): Promise<BuiltTx> => {
    const settingsUtxo = await findSettingsUtxo(this.provider, this.settings);
    if (settingsUtxo === undefined) {
      throw new Error(
        `Settings UTxO not found at ${this.settings.address}. ` +
          "Launch the Settings instance first (`just settings-init`).",
      );
    }
    const datum = parseTimedDatum(giftCardUtxo);
    const tokenNameHex = stringToHex(datum.tokenName);
    const giftCardScript = this.giftCardCbor(
      tokenNameHex,
      datum.seedTxHash,
      datum.seedOutputIndex,
    );
    const policyId = resolveScriptHash(giftCardScript, LANGUAGE_VERSION);
    const timedRedeemScript = this.timedRedeemCbor(tokenNameHex, policyId);
    const now = Date.now();

    if (action === "redeem") {
      if (now >= datum.deadlineMs) {
        throw new Error(
          `Deadline ${new Date(datum.deadlineMs).toISOString()} has passed; ` +
            "only the giver can reclaim now.",
        );
      }
    } else {
      if (now < datum.deadlineMs) {
        throw new Error(
          `Deadline ${new Date(datum.deadlineMs).toISOString()} has not passed yet; ` +
            "only the recipient can redeem now.",
        );
      }
    }

    return this.builder.build(
      [
        spend.plutus({
          utxo: giftCardUtxo,
          script: { code: timedRedeemScript, version: LANGUAGE_VERSION },
          redeemer: { data: action === "redeem" ? mConStr0([]) : mConStr1([]) },
          label: "timedGiftCard",
        }),
        mint.plutus({
          script: { code: giftCardScript, version: LANGUAGE_VERSION },
          redeemer: { data: mConStr1([]) },
          assets: { [tokenNameHex]: -1n },
        }),
        referenceInput({ utxo: settingsUtxo, label: "settings" }),
        // The validity range must lie entirely before (redeem) or after
        // (reclaim) the deadline; `until` is exclusive, `from` is inclusive,
        // so reclaim starts a margin past the deadline.
        validity(
          action === "redeem"
            ? { until: datum.deadlineMs }
            : { from: Math.max(datum.deadlineMs, now) + RECLAIM_MARGIN_MS },
        ),
        guard.pubKey({
          keyHash:
            action === "redeem" ? datum.recipientKeyHash : datum.giverKeyHash,
        }),
      ],
      { payer: this.wallet },
    );
  };

  /**
   * Build a transaction that burns a timed gift-card token and releases the
   * locked assets to the wallet, as the recipient, before the deadline.
   * The wallet must hold the recipient's key (it pays and signs).
   */
  redeemTimedGiftCard = (giftCardUtxo: UTxO): Promise<BuiltTx> =>
    this.spendTimedGiftCard(giftCardUtxo, "redeem");

  /**
   * Build a transaction that burns a timed gift-card token and returns the
   * locked assets to the wallet, as the giver, after the deadline.
   */
  reclaimTimedGiftCard = (giftCardUtxo: UTxO): Promise<BuiltTx> =>
    this.spendTimedGiftCard(giftCardUtxo, "reclaim");

  /**
   * Find the timed gift-card UTxO produced by a `createTimedGiftCard`
   * transaction: the output carrying an inline datum.
   */
  getTimedGiftCardUtxo = async (txHash: string): Promise<UTxO | undefined> => {
    const utxos = await this.provider.fetchUTxOs(txHash);
    return utxos.find((u) => u.output.plutusData !== undefined);
  };
}
