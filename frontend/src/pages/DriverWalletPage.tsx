import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
  getMyDriverWallet,
  getTripWallet,
  listTrips,
  releaseDriverFunds,
  withdrawDriverFunds,
} from "../lib/driver";
import type { DriverWalletAccount, DriverWalletSummary } from "../lib/driver";
import { formatReference, formatStatus } from "../lib/presentation";

export default function DriverWalletPage() {
  const [wallets, setWallets] = useState<DriverWalletSummary[]>([]);
  const [driverWallet, setDriverWallet] = useState<DriverWalletAccount | null>(null);
  const [trips, setTrips] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [releaseLoadingId, setReleaseLoadingId] = useState<string | null>(null);
  const [releaseMessage, setReleaseMessage] = useState<string | null>(null);
  const [withdrawalOpen, setWithdrawalOpen] = useState(false);
  const [withdrawalAmount, setWithdrawalAmount] = useState("");
  const [withdrawalPhone, setWithdrawalPhone] = useState("");
  const [withdrawalSubmitting, setWithdrawalSubmitting] = useState(false);
  const [withdrawalMessage, setWithdrawalMessage] = useState<string | null>(null);
  const [withdrawalIdempotencyKey, setWithdrawalIdempotencyKey] = useState<string | null>(null);

  async function loadWalletData() {
    try {
      setLoading(true);
      const [tripsResponse, accountResponse] = await Promise.all([listTrips(), getMyDriverWallet()]);
      const tripList = tripsResponse.data ?? [];
      setTrips(tripList);
      setDriverWallet(accountResponse.data);

      const walletResults = await Promise.allSettled(
        tripList.map(async (trip) => {
          const walletResponse = await getTripWallet(trip.id);
          return walletResponse.data;
        }),
      );

      const walletEntries = walletResults
        .filter((result): result is PromiseFulfilledResult<DriverWalletSummary> => result.status === "fulfilled")
        .map((result) => result.value);
      const unexpectedFailure = walletResults.find(
        (result) => result.status === "rejected" && result.reason?.status !== "404",
      );

      setWallets(walletEntries);
      setError(
        unexpectedFailure
          ? "Some trip wallet details could not be loaded. Please retry."
          : null,
      );
    } catch (caughtError: any) {
      setError(caughtError?.error ?? "Failed to load wallet details.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadWalletData();
  }, []);

  async function handleWithdrawal(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const amount = Number(withdrawalAmount);
    if (!Number.isSafeInteger(amount) || amount <= 0 || amount > Number(driverWallet?.availableBalance ?? 0)) {
      setWithdrawalMessage("Enter a whole-shilling amount within your available balance.");
      return;
    }

    setWithdrawalSubmitting(true);
    setWithdrawalMessage(null);
    const idempotencyKey = withdrawalIdempotencyKey ?? crypto.randomUUID();
    setWithdrawalIdempotencyKey(idempotencyKey);
    try {
      const response = await withdrawDriverFunds({
        amount,
        phoneNumber: withdrawalPhone,
        idempotencyKey,
      });
      const payout = response.data;
      const status = payout.mpesaPayoutStatus;
      setWithdrawalMessage(
        payout.note?.startsWith("Mock payout")
          ? "Mock withdrawal simulated; no money was sent to M-Pesa."
          : status === "COMPLETED"
            ? "M-Pesa withdrawal completed."
            : status === "FAILED"
              ? "M-Pesa withdrawal failed. The reserved balance has been restored."
              : status === "UNKNOWN"
                ? "Payout status is being reconciled. The funds remain reserved; do not submit another withdrawal."
                : "Payout request accepted. The funds remain reserved until M-Pesa confirms the result.",
      );
      setWithdrawalOpen(false);
      setWithdrawalAmount("");
      setWithdrawalPhone("");
      setWithdrawalIdempotencyKey(null);
      await loadWalletData();
    } catch (caughtError: any) {
      setWithdrawalMessage(caughtError?.error ?? "Unable to submit withdrawal. Retry safely without changing the amount or phone.");
      if (Number(caughtError?.status) > 0 && Number(caughtError?.status) < 500) {
        setWithdrawalIdempotencyKey(null);
      }
    } finally {
      setWithdrawalSubmitting(false);
    }
  }

  async function handleRelease(tripId: string) {
    if (!tripId) return;
    setReleaseMessage(null);
    setReleaseLoadingId(tripId);

    try {
      const response = await releaseDriverFunds(tripId);
      const updated = response.data ?? null;
      if (updated?.tripId) {
        const walletResponse = await getTripWallet(updated.tripId);
        const nextWallet = walletResponse.data;
        setWallets((current) => {
          const withoutCurrent = current.filter((entry) => entry.tripId !== updated.tripId);
          return [...withoutCurrent, nextWallet];
        });
      }
      setReleaseMessage("Driver-fee installment credited to the internal driver wallet. No external payout was made.");
    } catch (caughtError: any) {
      setReleaseMessage(caughtError?.error ?? "Unable to release driver funds right now.");
    } finally {
      setReleaseLoadingId(null);
    }
  }

  const withdrawalPending = driverWallet?.withdrawals.some((withdrawal) =>
    ["SUBMITTING", "SUBMITTED", "UNKNOWN"].includes(withdrawal.mpesaPayoutStatus ?? ""),
  ) ?? false;

  return (
    <section className="screen-card">
      <div className="page-header-row compact">
        <div>
          <p className="eyebrow">Driver wallet</p>
          <h1>My Wallet</h1>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <button type="button" className="secondary-button" onClick={() => void loadWalletData()} disabled={loading}>
            Refresh wallet
          </button>
          <Link to="/driver/trips" className="secondary-link-button">View trips</Link>
        </div>
      </div>

      {error ? <div className="error-box">{error}</div> : null}
      {releaseMessage ? <div className="success-box">{releaseMessage}</div> : null}
      {withdrawalMessage ? <div className={withdrawalMessage.toLowerCase().includes("failed") || withdrawalMessage.toLowerCase().includes("unable") ? "error-box" : "success-box"} role="status">{withdrawalMessage}</div> : null}

      <div className="driver-wallet-kpis">
        <div className="driver-wallet-kpi">
          <span className="driver-wallet-kpi-icon" aria-hidden="true">✓</span>
          <div>
            <span>Available balance</span>
            <strong>KSh {Number(driverWallet?.availableBalance ?? 0).toFixed(2)}</strong>
            <small>Ready for withdrawal</small>
          </div>
          <button
            type="button"
            className="secondary-button"
            onClick={() => {
              setWithdrawalMessage(null);
              setWithdrawalOpen(true);
            }}
            disabled={loading || withdrawalPending || Number(driverWallet?.availableBalance ?? 0) < 1}
          >
            {withdrawalPending ? "Withdrawal processing" : "Withdraw to M-Pesa"}
          </button>
        </div>
        <div className="driver-wallet-kpi pending">
          <span className="driver-wallet-kpi-icon" aria-hidden="true">⌛</span>
          <div>
            <span>Pending wallet balance</span>
            <strong>KSh {Number(driverWallet?.pendingBalance ?? 0).toFixed(2)}</strong>
            <small>Not yet available for withdrawal</small>
          </div>
        </div>
      </div>
      <p className="status-text" style={{ marginTop: -12, marginBottom: 20 }}>
        Pending M-Pesa withdrawals remain reserved until a confirmed result is received.
      </p>
      {withdrawalPending && (
        <div className="status-text" role="status" style={{ marginBottom: 18, padding: 12, borderRadius: 10, background: "#fff5ec", border: "1px solid #ffd7ad" }}>
          A withdrawal is still processing or awaiting reconciliation. New withdrawals are disabled until its outcome is confirmed.
        </div>
      )}

      {withdrawalOpen && (
        <div
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !withdrawalSubmitting && !withdrawalIdempotencyKey) {
              setWithdrawalOpen(false);
            }
          }}
          style={{ position: "fixed", inset: 0, zIndex: 1000, display: "grid", placeItems: "center", padding: 16, background: "rgba(15, 23, 42, 0.55)" }}
        >
          <form
            role="dialog"
            aria-modal="true"
            aria-labelledby="withdrawal-title"
            onSubmit={handleWithdrawal}
            style={{ width: "min(100%, 440px)", padding: 24, borderRadius: 18, background: "#fff", boxShadow: "0 24px 80px rgba(0,0,0,.24)" }}
          >
            <h2 id="withdrawal-title">Withdraw to M-Pesa</h2>
            <p>Available balance: KSh {Number(driverWallet?.availableBalance ?? 0).toFixed(2)}. Withdrawals must be a whole number of shillings.</p>
            <label style={{ display: "grid", gap: 6, marginTop: 16 }}>
              Amount (KSh)
              <input
                type="number"
                min="1"
                step="1"
                required
                value={withdrawalAmount}
                onChange={(event) => setWithdrawalAmount(event.target.value)}
                disabled={withdrawalSubmitting || Boolean(withdrawalIdempotencyKey)}
              />
            </label>
            <label style={{ display: "grid", gap: 6, marginTop: 12 }}>
              M-Pesa phone number
              <input
                type="tel"
                autoComplete="tel"
                placeholder="07XX XXX XXX"
                required
                value={withdrawalPhone}
                onChange={(event) => setWithdrawalPhone(event.target.value)}
                disabled={withdrawalSubmitting || Boolean(withdrawalIdempotencyKey)}
              />
            </label>
            {withdrawalMessage && <div className="error-box" role="alert" style={{ marginTop: 14 }}>{withdrawalMessage}</div>}
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 10, marginTop: 20 }}>
              {!withdrawalIdempotencyKey && (
                <button type="button" className="secondary-button" onClick={() => setWithdrawalOpen(false)} disabled={withdrawalSubmitting}>
                  Cancel
                </button>
              )}
              <button
                type="submit"
                className="primary-button"
                disabled={withdrawalSubmitting || !withdrawalAmount || !withdrawalPhone}
              >
                {withdrawalSubmitting ? "Submitting…" : withdrawalIdempotencyKey ? "Retry safely" : "Request withdrawal"}
              </button>
            </div>
          </form>
        </div>
      )}

      {loading ? (
        <p className="status-text">Loading wallet data…</p>
      ) : wallets.length === 0 ? (
        <div className="empty-state">
          <p>No trip wallet activity yet.</p>
        </div>
      ) : (
        <div style={{ display: "grid", gap: 18 }}>
          {wallets.map((wallet) => {
            const trip = trips.find((item) => item.id === wallet.tripId);
            const legacyAccounting = wallet.releaseAccountingVersion !== 2;
            const firstReleaseAmount = wallet.firstRelease;
            const finalReleaseAmount = wallet.finalRelease;
            const firstRelease = wallet.transactions?.find((transaction) => transaction.type === "DRIVER_FIRST_RELEASE");
            const finalRelease = wallet.transactions?.find((transaction) => transaction.type === "DRIVER_FINAL_RELEASE");
            const tripStatus = wallet.trip?.status ?? trip?.status;
            const paymentConfirmed = wallet.trip?.payment?.status === "CONFIRMED";
            const disputeHeld = ["OPEN", "UNDER_REVIEW"].includes(wallet.trip?.dispute?.status ?? "")
              || tripStatus === "DISPUTED";
            const refundHeld = Boolean(wallet.trip?.refunds?.length);
            const canReleaseFirst = !legacyAccounting
              && !firstRelease
              && tripStatus === "TRIP_ACTIVE"
              && paymentConfirmed
              && !disputeHeld
              && !refundHeld;

            return (
              <div key={wallet.id ?? wallet.tripId} className="trip-detail-panel" style={{ padding: 20 }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, marginBottom: 16 }}>
                  <div>
                    <div className="eyebrow">Trip wallet</div>
                    <strong>{formatReference("trip", trip?.id ?? wallet.tripId)}</strong>
                  </div>
                  {tripStatus ? (
                    <span className={`status-badge status-${String(tripStatus).toLowerCase()}`}>{formatStatus(tripStatus)}</span>
                  ) : null}
                </div>

                <div className="driver-wallet-breakdown">
                  <div className="driver-wallet-breakdown-row">
                    <div>
                      <span>Trip payment</span>
                      <strong>KSh {Number(wallet.customerPaymentAmount ?? 0).toFixed(2)}</strong>
                    </div>
                    <div>
                      <span>Fuel allocated</span>
                      <strong>KSh {Number(wallet.fuelAllocated ?? wallet.fuelBudget ?? 0).toFixed(2)}</strong>
                    </div>
                    <div>
                      <span>CarGo fee</span>
                      <strong>KSh {Number(wallet.carGoFee ?? 0).toFixed(2)}</strong>
                    </div>
                  </div>
                  <div className="driver-wallet-breakdown-row">
                    <div>
                      <span>Driver fee</span>
                      <strong>KSh {Number(wallet.driverFee ?? 0).toFixed(2)}</strong>
                    </div>
                    <div>
                      <span>First release</span>
                      <strong>KSh {firstReleaseAmount.toFixed(2)}</strong>
                    </div>
                    <div>
                      <span>Release status</span>
                      <strong className={legacyAccounting ? "wallet-status-schedule" : firstRelease ? "wallet-status-credited" : "wallet-status-pending"}>
                        {legacyAccounting ? "Schedule only" : firstRelease ? "Credited" : "Pending"}
                      </strong>
                    </div>
                  </div>
                  <div className="driver-wallet-breakdown-row">
                    <div>
                      <span>Final release</span>
                      <strong>KSh {finalReleaseAmount.toFixed(2)}</strong>
                    </div>
                    <div>
                      <span>Release status</span>
                      <strong className={legacyAccounting ? "wallet-status-schedule" : finalRelease ? "wallet-status-credited" : "wallet-status-pending"}>
                        {legacyAccounting ? "Schedule only" : finalRelease ? "Credited" : "Pending"}
                      </strong>
                    </div>
                    <div>
                      <span>Payment status</span>
                      <strong>{formatStatus(wallet.trip?.payment?.status)}</strong>
                    </div>
                  </div>
                  <div>
                    <dt>Unreleased driver compensation</dt>
                    <dd>{legacyAccounting ? "Unreconciled legacy balance" : `KSh ${Number(wallet.driverCompensationRemaining ?? 0).toFixed(2)}`}</dd>
                  </div>
                  <div>
                    <dt>Fuel status</dt>
                    <dd>{wallet.fuelAccountingStatus === "RESTRICTED" ? "Restricted · unavailable for spending" : "Legacy allocation · unreconciled"}</dd>
                  </div>
                  {wallet.fuelAccountingStatus === "RESTRICTED" ? (
                    <>
                      <div><dt>Fuel spent</dt><dd>KSh {Number(wallet.fuelSpent ?? 0).toFixed(2)}</dd></div>
                      <div><dt>Fuel payment pending</dt><dd>KSh {Number(wallet.fuelPending ?? 0).toFixed(2)}</dd></div>
                      <div><dt>Fuel remaining (restricted)</dt><dd>KSh {Number(wallet.fuelRemaining ?? 0).toFixed(2)}</dd></div>
                    </>
                  ) : null}
                  <div>
                    <dt>Driver completion confirmation</dt>
                    <dd>{wallet.trip?.driverCompletionConfirmedAt ? "Confirmed" : "Awaiting driver"}</dd>
                  </div>
                  <div>
                    <dt>Customer completion confirmation</dt>
                    <dd>{wallet.trip?.customerCompletionConfirmedAt ? "Confirmed" : "Awaiting customer"}</dd>
                  </div>
                  <div>
                    <dt>Dispute / hold</dt>
                    <dd>{disputeHeld ? "Funds held for active dispute" : refundHeld ? "Funds held for pending refund" : "No active dispute or pending refund"}</dd>
                  </div>
                </div>

                {legacyAccounting ? (
                  <div className="error-box" role="status" style={{ marginTop: 14 }}>
                    This wallet contains historical release accounting that may combine fuel and driver compensation. Existing records are preserved and no further automatic release is allowed until reconciliation.
                  </div>
                ) : null}

                {Array.isArray(wallet.transactions) && wallet.transactions.length > 0 ? (
                  <div style={{ marginTop: 16 }}>
                    <div className="eyebrow" style={{ marginBottom: 12 }}>Transaction history</div>
                    <div style={{ display: "grid", gap: 8 }}>
                      {wallet.transactions.map((transaction) => (
                        <div key={transaction.id} style={{ display: "flex", justifyContent: "space-between", gap: 12, background: "#f8fafc", border: "1px solid #dfe6ee", borderRadius: 12, padding: "10px 12px" }}>
                          <div>
                            <strong>
                              {legacyAccounting && ["DRIVER_FIRST_RELEASE", "DRIVER_FINAL_RELEASE"].includes(transaction.type)
                                ? `Legacy recorded release · ${formatStatus(transaction.type)}`
                                : formatStatus(transaction.type)}
                            </strong>
                            <div style={{ color: "#4e5d73", fontSize: 12 }}>{transaction.note ?? "Wallet transaction"}</div>
                          </div>
                          <div style={{ fontWeight: 700 }}>KSh {Number(transaction.amount ?? 0).toFixed(2)}</div>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}

                {canReleaseFirst && (
                  <div style={{ marginTop: 18, display: "flex", justifyContent: "flex-end" }}>
                    <button
                      type="button"
                      className="primary-button"
                      onClick={() => handleRelease(wallet.tripId ?? "")}
                      disabled={releaseLoadingId === wallet.tripId}
                    >
                      {releaseLoadingId === wallet.tripId ? "Crediting..." : "Credit first driver installment"}
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
      {driverWallet?.withdrawals?.length ? (
        <div style={{ marginTop: 24 }}>
          <h2>Recent withdrawals</h2>
          <div style={{ display: "grid", gap: 8 }}>
            {driverWallet.withdrawals.map((withdrawal) => (
              <div key={withdrawal.id} style={{ display: "flex", justifyContent: "space-between", gap: 12, alignItems: "center", background: "#f8fafc", border: "1px solid #dfe6ee", borderRadius: 12, padding: "12px 14px" }}>
                <div>
                  <strong>{formatStatus(withdrawal.mpesaPayoutStatus ?? "SUBMITTING")}</strong>
                  <div className="status-text">
                    {withdrawal.mpesaFailureReason ?? withdrawal.note ?? "M-Pesa withdrawal"}
                  </div>
                  {withdrawal.mpesaReceiptNumber && <div className="status-text">Receipt: {withdrawal.mpesaReceiptNumber}</div>}
                </div>
                <strong>KSh {Number(withdrawal.amount).toFixed(2)}</strong>
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </section>
  );
}
