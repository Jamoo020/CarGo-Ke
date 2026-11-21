import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { getTransportRequests } from "../lib/customer";
import { TransportRequest } from "../types/customer";
import { ApiError } from "../types/auth";
import { formatLocation, formatReference, formatStatus } from "../lib/presentation";

export default function CustomerRequestsPage() {
  const [requests, setRequests] = useState<TransportRequest[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let isMounted = true;

    getTransportRequests()
      .then((response) => {
        if (!isMounted) return;
        setRequests(response.data ?? []);
        setError(null);
      })
      .catch((caughtError) => {
        if (!isMounted) return;
        const apiError = caughtError as ApiError;
        setError(apiError.error ?? "Failed to load requests");
        setRequests([]);
      })
      .finally(() => {
        if (isMounted) {
          setIsLoading(false);
        }
      });

    return () => {
      isMounted = false;
    };
  }, []);

  function formatDate(dateString: string): string {
    try {
      return new Date(dateString).toLocaleDateString("en-US", {
        year: "numeric",
        month: "short",
        day: "numeric",
      });
    } catch {
      return "";
    }
  }

  function formatCurrency(value: number): string {
    return new Intl.NumberFormat("en-KE", {
      style: "currency",
      currency: "KES",
      maximumFractionDigits: 0,
    }).format(value);
  }

  return (
    <section className="screen-card">
      <div className="page-header-row">
        <div>
          <p className="eyebrow">Trip activity</p>
          <h1>My Transport Requests</h1>
        </div>
        <Link to="/customer/requests/new" className="primary-link-button">New Request</Link>
      </div>

      {error ? (
        <div className="error-box">
          <strong>Error:</strong> {error}
        </div>
      ) : null}

      {isLoading ? (
        <p className="status-text">Loading requests…</p>
      ) : requests.length === 0 ? (
        <div className="empty-state">
          <p>No transport requests yet.</p>
          <Link to="/customer/requests/new">Create your first request</Link>
        </div>
      ) : (
        <ul className="request-list">
          {requests.map((request) => (
            <li key={request.id} className="request-item">
              <Link
                to={`/customer/requests/${request.id}`}
                className="request-ticket"
                aria-label={`View details for ${formatReference("request", request.id)}`}
              >
                <div className="request-ticket-main">
                  <div className="request-ticket-route">
                    <div className="request-route-line" aria-hidden="true">
                      <span className="request-route-dot request-route-dot-pickup" />
                      <span className="request-route-dash" />
                      <span className="request-route-dot request-route-dot-destination" />
                    </div>

                    <div className="request-ticket-addresses">
                      <div className="request-route-stop">
                        <span>Pickup</span>
                        <strong>
                          {formatLocation(
                            request.pickupAddress || request.origin,
                            request.pickupLatitude,
                            request.pickupLongitude,
                          )}
                        </strong>
                      </div>
                      <div className="request-route-stop">
                        <span>Destination</span>
                        <strong>
                          {formatLocation(
                            request.destinationAddress || request.destination,
                            request.destinationLatitude,
                            request.destinationLongitude,
                          )}
                        </strong>
                      </div>
                    </div>
                  </div>

                  <div className="request-ticket-meta">
                    <span className="request-id">{formatReference("request", request.id)}</span>
                    {request.createdAt && (
                      <span className="request-date">{formatDate(request.createdAt)}</span>
                    )}
                  </div>
                </div>

                <div className="request-ticket-summary">
                  <span className={`status-badge status-${request.status.toLowerCase()}`}>
                    {formatStatus(request.status)}
                  </span>
                  <div className="request-ticket-price">
                    <span>Booking amount</span>
                    <strong>
                      {request.trip?.bookingAmount != null
                        ? formatCurrency(request.trip.bookingAmount)
                        : "Pending"}
                    </strong>
                  </div>
                  <span className="request-ticket-action">
                    View Details
                  </span>
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
