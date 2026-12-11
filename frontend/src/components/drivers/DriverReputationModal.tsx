import { useEffect, useState } from "react";
import { getDriverReputation } from "../../lib/customer";
import type { DriverReputationData } from "../../types/customer";

interface DriverReputationModalProps {
  driverId: string;
  driverName: string;
  onClose: () => void;
}

function renderStars(rating: number) {
  const filled = Math.max(0, Math.min(5, Math.round(rating)));
  return `${"★".repeat(filled)}${"☆".repeat(5 - filled)}`;
}

function getErrorMessage(error: unknown) {
  if (
    typeof error === "object" &&
    error !== null &&
    "error" in error &&
    typeof error.error === "string"
  ) {
    return error.error;
  }
  if (error instanceof Error) {
    return error.message;
  }
  return "Failed to load driver reputation.";
}

export default function DriverReputationModal({
  driverId,
  driverName,
  onClose,
}: DriverReputationModalProps) {
  const [reputation, setReputation] = useState<DriverReputationData | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let isCurrent = true;
    setIsLoading(true);
    setError(null);
    setReputation(null);

    async function loadReputation() {
      try {
        const response = await getDriverReputation(driverId);
        if (isCurrent) setReputation(response.data);
      } catch (caughtError) {
        if (isCurrent) setError(getErrorMessage(caughtError));
      } finally {
        if (isCurrent) setIsLoading(false);
      }
    }

    void loadReputation();
    return () => {
      isCurrent = false;
    };
  }, [driverId]);

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") onClose();
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  const averageRating = reputation?.averageRating ?? null;
  const filledStars = Math.max(0, Math.min(5, Math.round(averageRating ?? 0)));

  return (
    <div className="payment-method-modal">
      <div className="modal-overlay" aria-hidden="true" onClick={onClose} />
      <section
        className="modal-content"
        role="dialog"
        aria-modal="true"
        aria-labelledby="driver-reputation-title"
        style={{
          width: "min(640px, calc(100% - 1.5rem))",
          maxHeight: "calc(100vh - 2rem)",
          overflowY: "auto",
        }}
      >
        <div style={{ display: "flex", justifyContent: "space-between", gap: "1rem", alignItems: "start" }}>
          <div>
            <h3 id="driver-reputation-title">Driver reputation</h3>
            <p className="modal-subtitle">{driverName}</p>
          </div>
          <button type="button" className="secondary-button" onClick={onClose} autoFocus>
            Close
          </button>
        </div>

        {isLoading ? (
          <p role="status">Loading driver history and reviews…</p>
        ) : error ? (
          <p className="error-box" role="alert">{error}</p>
        ) : reputation ? (
          <>
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(9rem, 1fr))",
                gap: "1rem",
                margin: "1rem 0",
              }}
            >
              <div>
                <small>Average rating</small>
                <p>
                  <span
                    aria-label={
                      averageRating === null
                        ? "No ratings yet"
                        : `${averageRating.toFixed(1)} out of 5 stars`
                    }
                  >
                    {renderStars(filledStars)}
                  </span>{" "}
                  <strong>
                    {averageRating === null ? "No ratings yet" : `${averageRating.toFixed(1)} / 5`}
                  </strong>
                </p>
                <small>{reputation.totalReviews} customer reviews</small>
              </div>
              <div>
                <small>Completed trips</small>
                <p><strong>{reputation.totalCompletedTrips}</strong></p>
              </div>
            </div>

            <section aria-labelledby="driver-vehicle-history-title">
              <h4 id="driver-vehicle-history-title">Vehicle history</h4>
              {reputation.completedTrips.length ? (
                <ul style={{ display: "grid", gap: "0.6rem", paddingLeft: "1.25rem" }}>
                  {reputation.completedTrips.map((trip) => (
                    <li key={trip.id}>
                      <strong>
                        {trip.vehicleDetail.make} {trip.vehicleDetail.model} ({trip.vehicleDetail.year})
                      </strong>
                      {" — Delivered successfully"}
                    </li>
                  ))}
                </ul>
              ) : (
                <p>No completed vehicle deliveries yet.</p>
              )}
            </section>

            <section aria-labelledby="driver-customer-reviews-title" style={{ marginTop: "1.25rem" }}>
              <h4 id="driver-customer-reviews-title">Customer reviews</h4>
              {reputation.reviews.length ? (
                <ul style={{ display: "grid", gap: "0.75rem", padding: 0, listStyle: "none" }}>
                  {reputation.reviews.map((review) => (
                    <li key={review.id}>
                      <span aria-label={`${review.rating} out of 5 stars`}>
                        {renderStars(review.rating)}
                      </span>
                      <p>{review.comment ? `“${review.comment}”` : "No written comment."}</p>
                      <small>{review.customer.fullName ?? "Customer"}</small>
                    </li>
                  ))}
                </ul>
              ) : (
                <p>No customer reviews yet.</p>
              )}
            </section>
          </>
        ) : null}
      </section>
    </div>
  );
}
