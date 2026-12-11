import { useMemo, useState } from "react";
import {
  BlockfrostProvider,
  BrowserWallet,
  KoiosProvider,
  type Wallet,
} from "@meshsdk/core";
import {
  keyHashOfAddressOrHash,
  parseTimedDatum,
  TimedGiftCardContract,
  type SettingsRef,
  type TimedGiftDatum,
} from "giftlock-off-chain";

const KOIOS_NETWORK = (import.meta.env.VITE_KOIOS_NETWORK as string) || "preprod";
const DEFAULT_SETTINGS: SettingsRef = {
  policyId: (import.meta.env.VITE_SETTINGS_POLICY_ID as string) || "",
  tokenName: (import.meta.env.VITE_SETTINGS_TOKEN_NAME as string) || "73657474696e6773",
  address: (import.meta.env.VITE_SETTINGS_ADDRESS as string) || "",
};

type GiftCardInfo = {
  txHash: string;
  datum: TimedGiftDatum;
  lovelace: string;
  timedAddress: string;
  policyId: string;
};

function providerFor(key: string) {
  if (key.trim()) {
    // Demeter's Blockfrost-compatible API (one key per network).
    return new BlockfrostProvider(
      `https://${key.trim()}.cardano-${KOIOS_NETWORK}.blockfrost-m1.demeter.run/api/v0`,
    );
  }
  // Koios public API needs no key.
  return new KoiosProvider(KOIOS_NETWORK as "preprod" | "preview");
}

export default function App() {
  const [wallet, setWallet] = useState<BrowserWallet | null>(null);
  const [walletName, setWalletName] = useState("");
  const [address, setAddress] = useState("");
  const [blockfrostKey, setBlockfrostKey] = useState("");
  const [settings, setSettings] = useState<SettingsRef>(DEFAULT_SETTINGS);

  const [tokenName, setTokenName] = useState("birthday-gift");
  const [lovelace, setLovelace] = useState("5000000");
  const [recipient, setRecipient] = useState("");
  const [deadline, setDeadline] = useState("");
  const [lookupTx, setLookupTx] = useState("");
  const [gift, setGift] = useState<GiftCardInfo | null>(null);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);

  const installedWallets: Wallet[] = useMemo(() => {
    try {
      return BrowserWallet.getInstalledWallets();
    } catch {
      return [];
    }
  }, []);

  const provider = useMemo(() => providerFor(blockfrostKey), [blockfrostKey]);
  const settingsReady =
    settings.policyId.length === 56 && settings.tokenName.length > 0 && settings.address.length > 0;

  async function connect(name: string) {
    await run(async () => {
      const w = await BrowserWallet.enable(name);
      const changeAddress = await w.getChangeAddress();
      setWallet(w);
      setWalletName(name);
      setAddress(changeAddress);
      setStatus(`Connected to ${name}.`);
    });
  }

  function disconnect() {
    setWallet(null);
    setWalletName("");
    setAddress("");
  }

  function makeContract() {
    if (!wallet) throw new Error("Connect a wallet first.");
    if (!settingsReady) throw new Error("Fill in the Settings instance first (see README).");
    return new TimedGiftCardContract({
      provider,
      network: KOIOS_NETWORK as "preprod" | "preview",
      wallet: wallet as never,
      settings,
    });
  }

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setStatus("");
    try {
      await fn();
    } catch (err) {
      setStatus(`Error: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
    }
  }

  async function create() {
    await run(async () => {
      const deadlineMs = Date.parse(deadline);
      if (!Number.isFinite(deadlineMs)) throw new Error("Deadline is not a valid date.");
      const contract = makeContract();
      const built = await contract.createTimedGiftCard(
        tokenName,
        { lovelace: BigInt(lovelace) },
        keyHashOfAddressOrHash(recipient.trim()),
        deadlineMs,
      );
      await built.sign();
      await built.submit();
      const txHash = built.txHash;
      setLookupTx(txHash);
      setGift(null);
      setStatus(`Created! Tx: ${txHash}. Use the tx hash below to look it up.`);
    });
  }

  async function lookup() {
    await run(async () => {
      const contract = makeContract();
      const utxo = await contract.getTimedGiftCardUtxo(lookupTx.trim());
      if (utxo === undefined) throw new Error("No gift-card output found for that tx hash.");
      const datum = parseTimedDatum(utxo);
      const lovelace =
        utxo.output.amount.find((a: { unit: string }) => a.unit === "lovelace")?.quantity ?? "0";
      const scripts = contract.getTimedScripts(datum.tokenName, {
        txHash: datum.seedTxHash,
        outputIndex: datum.seedOutputIndex,
      });
      setGift({
        txHash: lookupTx.trim(),
        datum,
        lovelace,
        timedAddress: scripts.timedRedeemAddress,
        policyId: scripts.policyId,
      });
      setStatus("Found the gift card on chain.");
    });
  }

  async function spend(action: "redeem" | "reclaim") {
    await run(async () => {
      const contract = makeContract();
      const utxo = await contract.getTimedGiftCardUtxo(lookupTx.trim());
      if (utxo === undefined) throw new Error("Look the gift card up first.");
      const built =
        action === "redeem"
          ? await contract.redeemTimedGiftCard(utxo)
          : await contract.reclaimTimedGiftCard(utxo);
      await built.sign();
      await built.submit();
      setStatus(
        `${action === "redeem" ? "Redeemed" : "Reclaimed"}! Tx: ${built.txHash}`,
      );
      setGift(null);
    });
  }

  const now = Date.now();
  const claimable = gift !== null && now < gift.datum.deadlineMs;
  const reclaimable = gift !== null && now >= gift.datum.deadlineMs;

  return (
    <main style={{ fontFamily: "system-ui, sans-serif", maxWidth: 720, margin: "0 auto", padding: 24 }}>
      <h1>GiftLock — timed gift cards</h1>
      <p>
        Lock ADA in a gift card for one recipient until a deadline. Before the
        deadline only the recipient can redeem it; after the deadline only the
        giver can reclaim it. Runs on Cardano preprod via Koios (no API key).
      </p>

      <section>
        <h2>1. Wallet</h2>
        {wallet ? (
          <p>
            Connected: {walletName} — {address.slice(0, 24)}…{" "}
            <button onClick={disconnect} disabled={busy}>Disconnect</button>
          </p>
        ) : installedWallets.length === 0 ? (
          <p>No CIP-30 wallet detected in this browser. Install Lace or Eternl and switch it to preprod.</p>
        ) : (
          <p>
            {installedWallets.map((w) => (
              <button
                key={w.name}
                onClick={() => void connect(w.name)}
                disabled={busy}
                style={{ marginRight: 8 }}
              >
                Connect {w.name}
              </button>
            ))}
          </p>
        )}
        <label>
          Blockfrost/Demeter key (optional — leave blank to use Koios):{" "}
          <input
            value={blockfrostKey}
            onChange={(e) => setBlockfrostKey(e.target.value)}
            placeholder="Demeter API key"
            size={40}
          />
        </label>
      </section>

      <section>
        <h2>2. Settings instance</h2>
        <p>
          Gift cards are gated by the Settings instance deployed on preprod
          (see README for its address). It must exist before creating a card.
        </p>
        <label>
          Settings policy id:{" "}
          <input
            value={settings.policyId}
            onChange={(e) => setSettings({ ...settings, policyId: e.target.value.trim() })}
            size={60}
          />
        </label>
        <br />
        <label>
          Settings token name (hex):{" "}
          <input
            value={settings.tokenName}
            onChange={(e) => setSettings({ ...settings, tokenName: e.target.value.trim() })}
            size={20}
          />
        </label>
        <br />
        <label>
          Settings address:{" "}
          <input
            value={settings.address}
            onChange={(e) => setSettings({ ...settings, address: e.target.value.trim() })}
            size={60}
          />
        </label>
      </section>

      <section>
        <h2>3. Create a timed gift card</h2>
        <label>
          Token name:{" "}
          <input value={tokenName} onChange={(e) => setTokenName(e.target.value)} />
        </label>
        <br />
        <label>
          Gift (lovelace):{" "}
          <input value={lovelace} onChange={(e) => setLovelace(e.target.value)} />
        </label>
        <br />
        <label>
          Recipient (bech32 address or key hash):{" "}
          <input
            value={recipient}
            onChange={(e) => setRecipient(e.target.value)}
            size={60}
          />
        </label>
        <br />
        <label>
          Deadline:{" "}
          <input
            type="datetime-local"
            value={deadline}
            onChange={(e) => setDeadline(e.target.value)}
          />
        </label>
        <br />
        <button onClick={() => void create()} disabled={busy || !wallet}>
          Create gift card
        </button>
      </section>

      <section>
        <h2>4. Find &amp; spend a gift card</h2>
        <label>
          Create tx hash:{" "}
          <input
            value={lookupTx}
            onChange={(e) => setLookupTx(e.target.value.trim())}
            size={64}
          />
        </label>{" "}
        <button onClick={() => void lookup()} disabled={busy}>
          Look up
        </button>
        {gift && (
          <div style={{ border: "1px solid #888", padding: 12, marginTop: 12 }}>
            <p>Token: {gift.datum.tokenName}</p>
            <p>Gift: {gift.lovelace} lovelace</p>
            <p>Giver: {gift.datum.giverKeyHash}</p>
            <p>Recipient: {gift.datum.recipientKeyHash}</p>
            <p>Deadline: {new Date(gift.datum.deadlineMs).toLocaleString()}</p>
            {gift.timedAddress && <p>Script address: {gift.timedAddress}</p>}
            {gift.policyId && <p>Policy id: {gift.policyId}</p>}
            <button
              onClick={() => void spend("redeem")}
              disabled={busy || !claimable}
              style={{ marginRight: 8 }}
            >
              Redeem (recipient, before deadline)
            </button>
            <button onClick={() => void spend("reclaim")} disabled={busy || !reclaimable}>
              Reclaim (giver, after deadline)
            </button>
            {!claimable && !reclaimable && <p>This card is still locked.</p>}
          </div>
        )}
      </section>

      {status && <p style={{ marginTop: 16 }}>{status}</p>}
    </main>
  );
}
