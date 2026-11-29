import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { forceResolveTrip, getTrip, type ForceResolveAction } from "../../lib/admin";
import { listTripInspections } from "../../lib/driver";
import TripInspectionCard from "../../components/trips/TripInspectionCard";
import { formatDateTime, formatDisplayName, formatLocation, formatReference, formatStatus, formatVehicle } from "../../lib/presentation";

type AdminTripDetail = Awaited<ReturnType<typeof getTrip>>["data"];

export default function TripDetailPage() {
  const { tripId } = useParams();
  const [trip, setTrip] = useState<AdminTripDetail | null>(null);
  const [inspections, setInspections] = useState<any[]>([]);
  const [inspectionsLoading, setInspectionsLoading] = useState(false);
  const [inspectionsError, setInspectionsError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [forceResolveOpen, setForceResolveOpen] = useState(false);
  const [forceResolveAction, setForceResolveAction] = useState<ForceResolveAction>("FORCE_CANCEL");
  const [forceResolveReason, setForceResolveReason] = useState("");
  const [forceResolveConfirmed, setForceResolveConfirmed] = useState(false);
  const [forceResolveSaving, setForceResolveSaving] = useState(false);
  const [forceResolveError, setForceResolveError] = useState<string | null>(null);
  const [forceResolveResult, setForceResolveResult] = useState<string | null>(null);

  useEffect(() => {
    if (!tripId) {
      setError("Trip ID is required.");
      setLoading(false);
      return;
    }
    const resolvedTripId = tripId;
    let mounted = true;
    async function load() {
      setLoading(true);
      try {
        const res = await getTrip(resolvedTripId);
        if (!mounted) return;
        setTrip(res.data ?? null);
        setError(null);

        setInspectionsLoading(true);
        setInspectionsError(null);
        try {
          const inspectionResponse = await listTripInspections(resolvedTripId);
          if (mounted) setInspections(inspectionResponse.data ?? []);
        } catch (inspectionLoadError: any) {
          if (mounted) {
            setInspectionsError(inspectionLoadError?.error ?? "Unable to load inspection records.");
            setInspections([]);
          }
        } finally {
          if (mounted) setInspectionsLoading(false);
        }
      } catch (e: any) {
        setError(e?.error ?? "Failed to load trip");
      } finally {
        if (mounted) setLoading(false);
      }
    }
    load();
    return () => { mounted = false; };
  }, [tripId]);

  if (loading) return <p>Loading trip...</p>;
  if (error) return <p className="error">{error}</p>;
  if (!trip) return <p>Trip not found.</p>;

  const wallet = trip.tripWallet;
  const legacyWallet = wallet?.releaseAccountingVersion === 1
    || wallet?.fuelAccountingStatus === "LEGACY_UNRECONCILED";
  const reconciledWallet = wallet?.releaseAccountingVersion === 2
    && wallet.fuelAccountingStatus === "RESTRICTED";
  const forceCancellableStatuses = [
    "PAYMENT_PENDING",
    "BOOKED",
    "PICKUP_PENDING",
    "PICKUP_INSPECTION",
    "TRIP_START_PENDING",
    "TRIP_ACTIVE",
    "IN_TRANSIT",
    "DELIVERY_PENDING",
  ];
  const canForceResolve = trip.status === "DELIVERED" || forceCancellableStatuses.includes(trip.status);

  function openForceResolve() {
    if (!trip) return;
    setForceResolveAction(trip.status === "DELIVERED" ? "FORCE_COMPLETE" : "FORCE_CANCEL");
    setForceResolveReason("");
    setForceResolveConfirmed(false);
    setForceResolveError(null);
    setForceResolveResult(null);
    setForceResolveOpen(true);
  }

  async function submitForceResolve(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!trip || !forceResolveConfirmed || !forceResolveReason.trim()) return;
    const tripIdToResolve = trip.id;

    setForceResolveSaving(true);
    setForceResolveError(null);
    setForceResolveResult(null);
    try {
      const response = await forceResolveTrip(tripIdToResolve, {
        action: forceResolveAction,
        reason: forceResolveReason.trim(),
      });
      setTrip(response.data.trip as AdminTripDetail);
      setForceResolveOpen(false);

      if (response.data.action === "FORCE_COMPLETE") {
        setForceResolveResult(
          `Trip force-completed. KSh ${response.data.driverRelease?.amount ?? 0} was credited to the driver's available wallet balance.`,
        );
      } else if (response.data.refund) {
        const payoutError = response.data.payout?.error;
        setForceResolveResult(
          payoutError
            ? `Trip cancelled and refund recorded as pending. M-Pesa payout was not confirmed: ${payoutError}`
            : `Trip cancelled. KSh ${response.data.refund.amount} refund is ${response.data.refund.status.toLowerCase()}; provider callback confirmation is still required.`,
        );
      } else {
        setForceResolveResult("Trip cancelled. No confirmed payment was available to refund.");
      }

      try {
        const refreshedTrip = await getTrip(tripIdToResolve);
        setTrip(refreshedTrip.data ?? null);
      } catch {
        setForceResolveError("The action completed, but the latest trip details could not be reloaded.");
      }
    } catch (submitError: any) {
      setForceResolveError(submitError?.error ?? "Unable to force-resolve this trip.");
    } finally {
      setForceResolveSaving(false);
    }
  }

  return (
    <div>
      <h2>{formatReference("trip", trip.id)}</h2>
      <p>Status: {formatStatus(trip.status)}</p>
      <p>Customer: {formatDisplayName(trip.customer?.fullName, "Customer name not provided")}</p>
      <p>Driver: {formatDisplayName(trip.driver?.user?.fullName, "Driver name not provided")}</p>
      <p>Route: {formatLocation(trip.transportRequest?.pickupAddress || trip.transportRequest?.origin, trip.transportRequest?.pickupLatitude, trip.transportRequest?.pickupLongitude)} → {formatLocation(trip.transportRequest?.destinationAddress || trip.transportRequest?.destination, trip.transportRequest?.destinationLatitude, trip.transportRequest?.destinationLongitude)}</p>
      <p>Vehicle: {formatVehicle(trip.transportRequest?.vehicleDetail)}</p>
      <p>Booking amount: KSh {trip.bookingAmount}</p>
      <p>Driver fee: KSh {trip.driverFee}</p>
      {legacyWallet ? (
        <>
          <p>Historical driver amount released: KSh {trip.driverAmountReleased}</p>
          <p>Historical driver amount remaining: KSh {trip.driverAmountRemaining}</p>
          <div className="error-box" role="alert">
            <strong>Legacy wallet — reconciliation required.</strong>{" "}
            The historical released total may include fuel allocation and must not be interpreted as verified driver compensation.
            Historical transactions have not been adjusted.
          </div>
        </>
      ) : reconciledWallet ? (
        <>
          <p>Driver compensation released: KSh {wallet.driverCompensationReleased}</p>
          <p>Driver compensation remaining: KSh {wallet.driverCompensationRemaining}</p>
        </>
      ) : (
        <div className="error-box" role="status">
          Wallet accounting status is unavailable; release totals are not displayed as verified driver compensation.
        </div>
      )}
      <p>Refund amount: KSh {trip.refundAmount}</p>
      <p>Travel date: {formatDateTime(trip.transportRequest?.travelDateTime ?? trip.createdAt)}</p>
      <p>Updated: {formatDateTime(trip.updatedAt)}</p>

      <section style={{ marginTop: 24 }}>
        <h3>Inspection records</h3>
        {inspectionsLoading ? (
          <p role="status">Loading inspection records…</p>
        ) : inspectionsError ? (
          <div className="error-box">{inspectionsError}</div>
        ) : inspections.length > 0 ? (
          <div style={{ display: "grid", gap: 16 }}>
            {inspections.map((inspection) => (
              <TripInspectionCard
                key={inspection.id}
                title={`${inspection.type === "PICKUP" ? "Pickup" : "Delivery"} inspection`}
                inspection={inspection}
              />
            ))}
          </div>
        ) : (
          <p>No inspection records have been submitted for this trip.</p>
        )}
      </section>

      {forceResolveResult && <p role="status">{forceResolveResult}</p>}
      {forceResolveError && <p className="error" role="alert">{forceResolveError}</p>}
      {canForceResolve && (
        <section
          style={{
            border: "2px solid #b91c1c",
            borderRadius: 8,
            marginTop: 32,
            padding: 16,
          }}
        >
          <h3>Danger Zone</h3>
          <p>Force resolution changes the trip state and may create a financial release or refund.</p>
          <button
            type="button"
            onClick={openForceResolve}
            style={{ backgroundColor: "#b91c1c", color: "#fff" }}
          >
            Force Resolve
          </button>
        </section>
      )}

      {forceResolveOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="force-resolve-title"
          style={{
            background: "rgba(0, 0, 0, 0.45)",
            inset: 0,
            position: "fixed",
            zIndex: 1000,
            display: "grid",
            placeItems: "center",
            padding: 16,
          }}
        >
          <form
            onSubmit={submitForceResolve}
            style={{ background: "#fff", borderRadius: 8, maxWidth: 520, padding: 24, width: "100%" }}
          >
            <h3 id="force-resolve-title">Confirm force resolution</h3>
            <label htmlFor="force-resolve-action">Action</label>
            <select
              id="force-resolve-action"
              value={forceResolveAction}
              onChange={(event) => setForceResolveAction(event.target.value as ForceResolveAction)}
              disabled={forceResolveSaving}
            >
              {trip.status === "DELIVERED" ? (
                <option value="FORCE_COMPLETE">Force complete</option>
              ) : (
                <option value="FORCE_CANCEL">Force cancel</option>
              )}
            </select>

            <p>
              {forceResolveAction === "FORCE_COMPLETE"
                ? "This bypasses only the two completion confirmations. Delivery inspection, confirmed payment, reconciled wallet, driver approval, dispute, and refund checks remain enforced."
                : "This refunds only reconciled unearned driver compensation and unspent fuel. Previously released compensation and the platform fee are excluded. M-Pesa settlement remains pending until provider confirmation."}
            </p>

            <label htmlFor="force-resolve-reason">Reason (required)</label>
            <textarea
              id="force-resolve-reason"
              value={forceResolveReason}
              onChange={(event) => setForceResolveReason(event.target.value)}
              maxLength={500}
              required
              rows={4}
              disabled={forceResolveSaving}
            />
            <label style={{ display: "block", marginTop: 12 }}>
              <input
                type="checkbox"
                checked={forceResolveConfirmed}
                onChange={(event) => setForceResolveConfirmed(event.target.checked)}
                disabled={forceResolveSaving}
              />
              I understand this action is audited and may change financial balances.
            </label>
            {forceResolveError && <p className="error" role="alert">{forceResolveError}</p>}
            <div style={{ display: "flex", gap: 8, marginTop: 16 }}>
              <button
                type="submit"
                disabled={
                  forceResolveSaving ||
                  !forceResolveConfirmed ||
                  !forceResolveReason.trim()
                }
                style={{ backgroundColor: "#b91c1c", color: "#fff" }}
              >
                {forceResolveSaving ? "Resolving..." : "Confirm force resolve"}
              </button>
              <button
                type="button"
                onClick={() => setForceResolveOpen(false)}
                disabled={forceResolveSaving}
              >
                Cancel
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
