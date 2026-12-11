use aiken/collection/dict
use aiken/collection/list
use aiken/crypto.{VerificationKeyHash}
use aiken/interval.{Interval}
use cardano/assets.{AssetName, PolicyId, from_asset}
use cardano/transaction.{OutputReference, Transaction, placeholder}
use helpers.{
  mock_output_reference, test_policy_id, test_settings_policy,
  test_settings_token_name, test_token_name, with_settings,
}
use protocol_settings

// The timed gift-card spending validator: GiftLock.
//
// Same one-shot `gift_card` minting policy as the plain gift card (one unique
// token per gift card, burned on spend), but the locked funds can only leave
// through one of two paths, both gated by the contracts-library Settings
// protocol (no release while `pause_protocol` is true):
//
//   - Redeem: only the `recipient` named in the datum, and only while the
//     transaction's validity range lies entirely before `deadline`.
//   - Reclaim: only the `giver` named in the datum, and only once the
//     transaction's validity range lies entirely after `deadline`.
//
// The datum carries the seed fields of the plain gift card (so the off-chain
// code can re-derive the gift-card policy id and scripts from the UTxO)
// plus the giver, the recipient and the deadline.

// ------------------------------ DATUM ---------------------------------------
// ------------------------------------------------------------------------------

/// Inline datum locked with the gift at the `timed_redeem` script address.
pub type TimedGiftDatum {
  seed_tx_hash: ByteArray,
  seed_output_index: Int,
  token_name: ByteArray,
  giver: VerificationKeyHash,
  recipient: VerificationKeyHash,
  deadline: Int,
}

/// Redeemer for the timed spend validator.
pub type TimedAction {
  Redeem
  Reclaim
}

// ------------------------ TIMED REDEEM (SPEND) ------------------------------
// ------------------------------------------------------------------------------

/// Spending validator guarding a timed gift card. Parameters mirror `redeem`:
/// the gift-card token name, its policy id, and the Settings instance that can
/// pause redemptions.
validator timed_redeem(
  token_name: ByteArray,
  policy_id: ByteArray,
  settings_policy: PolicyId,
  settings_token_name: AssetName,
) {
  spend(
    datum_opt: Option<TimedGiftDatum>,
    action: TimedAction,
    _input: OutputReference,
    tx: Transaction,
  ) {
    expect Some(datum) = datum_opt

    let settings =
      protocol_settings.read(tx, settings_policy, settings_token_name)
    let Transaction { mint, extra_signatories, validity_range, .. } = tx
    // Exactly one asset of this policy is minted/burned in this transaction.
    expect [Pair(asset_name, amount)] =
      mint
        |> assets.tokens(policy_id)
        |> dict.to_pairs()
    let burns_token = !settings.pause_protocol && amount == -1 && asset_name == token_name
    when action is {
      Redeem ->
        burns_token
          && list.has(extra_signatories, datum.recipient)
          && interval.is_entirely_before(validity_range, datum.deadline)
      Reclaim ->
        burns_token
          && list.has(extra_signatories, datum.giver)
          && interval.is_entirely_after(validity_range, datum.deadline)
    }
  }

  else(_) {
    fail
  }
}

// --------------------------------- TESTS --------------------------------------
// ------------------------------------------------------------------------------

const test_giver: VerificationKeyHash =
  #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

const test_recipient: VerificationKeyHash =
  #"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"

const test_deadline = 1_700_000_000_000

fn test_datum() -> TimedGiftDatum {
  TimedGiftDatum {
    seed_tx_hash: #"0000000000000000000000000000000000000000000000000000000000000000",
    seed_output_index: 0,
    token_name: test_token_name,
    giver: test_giver,
    recipient: test_recipient,
    deadline: test_deadline,
  }
}

fn timed_tx(
  burn: Int,
  signatories: List<VerificationKeyHash>,
  range: Interval,
) -> Transaction {
  Transaction {
    ..placeholder,
    mint: from_asset(test_policy_id, test_token_name, burn),
    extra_signatories: signatories,
    validity_range: range,
  }
}

fn run_timed(
  action: TimedAction,
  tx: Transaction,
) -> Bool {
  timed_redeem.spend(
    test_token_name,
    test_policy_id,
    test_settings_policy,
    test_settings_token_name,
    Some(test_datum()),
    action,
    mock_output_reference(0),
    tx,
  )
}

test success_redeem_by_recipient_before_deadline() {
  let tx =
    timed_tx(-1, [test_recipient], interval.entirely_before(test_deadline))
      |> with_settings(False)
  run_timed(Redeem, tx)
}

test success_reclaim_by_giver_after_deadline() {
  let tx =
    timed_tx(-1, [test_giver], interval.entirely_after(test_deadline))
      |> with_settings(False)
  run_timed(Reclaim, tx)
}

test fail_redeem_by_non_recipient() fail {
  let tx =
    timed_tx(-1, [test_giver], interval.entirely_before(test_deadline))
      |> with_settings(False)
  run_timed(Redeem, tx)
}

test fail_redeem_after_deadline() fail {
  let tx =
    timed_tx(-1, [test_recipient], interval.entirely_after(test_deadline))
      |> with_settings(False)
  run_timed(Redeem, tx)
}

test fail_reclaim_before_deadline() fail {
  let tx =
    timed_tx(-1, [test_giver], interval.entirely_before(test_deadline))
      |> with_settings(False)
  run_timed(Reclaim, tx)
}

test fail_reclaim_by_non_giver() fail {
  let tx =
    timed_tx(-1, [test_recipient], interval.entirely_after(test_deadline))
      |> with_settings(False)
  run_timed(Reclaim, tx)
}

test fail_redeem_when_paused() fail {
  let tx =
    timed_tx(-1, [test_recipient], interval.entirely_before(test_deadline))
      |> with_settings(True)
  run_timed(Redeem, tx)
}

test fail_redeem_with_wrong_burn_amount() fail {
  let tx =
    timed_tx(-2, [test_recipient], interval.entirely_before(test_deadline))
      |> with_settings(False)
  run_timed(Redeem, tx)
}

test fail_redeem_without_datum() fail {
  let tx =
    timed_tx(-1, [test_recipient], interval.entirely_before(test_deadline))
      |> with_settings(False)
  timed_redeem.spend(
    test_token_name,
    test_policy_id,
    test_settings_policy,
    test_settings_token_name,
    None,
    Redeem,
    mock_output_reference(0),
    tx,
  )
}
