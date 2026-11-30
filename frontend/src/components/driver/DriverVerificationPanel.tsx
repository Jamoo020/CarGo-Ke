import { FormEvent, useEffect, useState } from "react";
import {
  DriverVerificationSummary,
  getMyDriverVerification,
  submitDriverVerification,
} from "../../lib/driver";

function getErrorMessage(error: unknown, fallback: string) {
  if (error instanceof Error) return error.message;
  if (
    typeof error === "object" &&
    error !== null &&
    "error" in error &&
    typeof error.error === "string"
  ) {
    return error.error;
  }
  return fallback;
}

export default function DriverVerificationPanel() {
  const [verification, setVerification] = useState<DriverVerificationSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [nationalId, setNationalId] = useState("");
  const [licenseNumber, setLicenseNumber] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  useEffect(() => {
    let mounted = true;
    getMyDriverVerification()
      .then(({ data }) => {
        if (mounted) setVerification(data);
      })
      .catch((loadError: unknown) => {
        if (mounted) {
          setError(getErrorMessage(loadError, "Unable to load verification status."));
        }
      })
      .finally(() => {
        if (mounted) setLoading(false);
      });

    return () => {
      mounted = false;
    };
  }, []);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const licensePhotos = Array.from(
      event.currentTarget.querySelector<HTMLInputElement>('input[name="licensePhoto"]')?.files ?? [],
    );
    const idPhotos = Array.from(
      event.currentTarget.querySelector<HTMLInputElement>('input[name="idPhoto"]')?.files ?? [],
    );
    if (licensePhotos.length !== 2 || idPhotos.length !== 2) {
      setError("Upload the front and back photo for both your driver’s license and national ID.");
      return;
    }

    setSubmitting(true);
    setError(null);
    setSuccess(null);
    try {
      const { data } = await submitDriverVerification({
        nationalId,
        licenseNumber,
        licensePhotos,
        idPhotos,
      });
      setVerification(data);
      setNationalId("");
      setLicenseNumber("");
      setSuccess("Your documents were submitted for review.");
    } catch (submitError: unknown) {
      setError(getErrorMessage(submitError, "Unable to submit verification documents."));
    } finally {
      setSubmitting(false);
    }
  }

  if (loading) {
    return <p className="status-text" role="status">Loading verification status…</p>;
  }
  if (!verification) {
    return <div className="error-box">{error ?? "Unable to load verification status."}</div>;
  }

  const canSubmit =
    verification.verificationStatus === "REJECTED" ||
    (verification.verificationStatus === "PENDING" && !verification.hasSubmittedDocuments);

  return (
    <section className="driver-verification-panel" aria-labelledby="driver-verification-heading">
      <div className="driver-verification-header">
        <div>
          <p className="eyebrow">Driver onboarding</p>
          <h2 id="driver-verification-heading">Identity verification</h2>
        </div>
        <span className={`driver-verification-status status-${verification.verificationStatus.toLowerCase()}`}>
          {verification.verificationStatus === "APPROVED"
            ? "Approved"
            : verification.verificationStatus === "REJECTED"
              ? "Needs resubmission"
              : verification.verificationStatus === "SUSPENDED"
                ? "Suspended"
                : "Pending"}
        </span>
      </div>

      {error && <div className="error-box" role="alert">{error}</div>}
      {success && <div className="success-box" role="status">{success}</div>}
      {verification.verificationReason && (
        <p className="driver-verification-reason">{verification.verificationReason}</p>
      )}

      {verification.verificationStatus === "APPROVED" && (
        <p>Your identity and driver documents have been approved.</p>
      )}
      {verification.verificationStatus === "SUSPENDED" && (
        <p>Contact support for help with your driver verification status.</p>
      )}
      {verification.verificationStatus === "PENDING" && verification.hasSubmittedDocuments && (
        <p>Your documents are awaiting admin review. You can submit quotes after approval.</p>
      )}

      {canSubmit && (
        <form className="driver-verification-form" onSubmit={handleSubmit}>
          <p>
            Submit front and back photos of your national ID and current driver’s license. Select the front photo first and back photo second. Images must be JPG, PNG, or WebP, up to 5 MB each.
          </p>
          <label htmlFor="driver-national-id">National ID number</label>
          <input
            id="driver-national-id"
            name="nationalId"
            value={nationalId}
            onChange={(event) => setNationalId(event.target.value)}
            maxLength={100}
            required
          />
          <label htmlFor="driver-license-number">License number</label>
          <input
            id="driver-license-number"
            name="licenseNumber"
            value={licenseNumber}
            onChange={(event) => setLicenseNumber(event.target.value)}
            maxLength={100}
            required
          />
          <label htmlFor="driver-license-photo">Driver’s license photos (front and back)</label>
          <input
            id="driver-license-photo"
            name="licensePhoto"
            type="file"
            accept="image/jpeg,image/png,image/webp"
            multiple
            required
          />
          <label htmlFor="driver-id-photo">National ID photos (front and back)</label>
          <input
            id="driver-id-photo"
            name="idPhoto"
            type="file"
            accept="image/jpeg,image/png,image/webp"
            multiple
            required
          />
          <button type="submit" className="primary-button" disabled={submitting}>
            {submitting ? "Submitting…" : verification.verificationStatus === "REJECTED" ? "Resubmit documents" : "Submit for verification"}
          </button>
        </form>
      )}
    </section>
  );
}
