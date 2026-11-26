import { useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "../hooks/useAuth";
import { apiRequest } from "../lib/api";
import { ApiError } from "../types/auth";

export default function AccountSettingsPage() {
  const { logout } = useAuth();
  const navigate = useNavigate();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function deleteAccount() {
    setError(null);
    setIsDeleting(true);

    try {
      await apiRequest<null>("/api/users/me", { method: "DELETE" });
      logout();
      navigate("/", { replace: true });
    } catch (caughtError) {
      const apiError = caughtError as ApiError;
      setError(apiError?.error ?? "Account deletion failed. Please try again.");
    } finally {
      setIsDeleting(false);
    }
  }

  return (
    <section className="screen-card account-settings-page">
      <p className="eyebrow">Account settings</p>
      <h1>Account</h1>
      <p>Manage your CarGoKe account and privacy choices.</p>

      <section className="account-danger-zone" aria-labelledby="account-danger-title">
        <h2 id="account-danger-title">Danger Zone</h2>
        <p>
          Deleting your account anonymizes your profile and signs you out.
          Existing trip and financial records are retained where required.
        </p>
        <button
          type="button"
          className="danger-button"
          onClick={() => {
            setError(null);
            dialogRef.current?.showModal();
          }}
        >
          Delete My Account
        </button>
      </section>

      <dialog
        ref={dialogRef}
        className="account-delete-dialog"
        aria-labelledby="account-delete-title"
        aria-describedby="account-delete-description"
      >
        <h2 id="account-delete-title">Delete your account?</h2>
        <p id="account-delete-description">
          Are you sure? This will anonymize your data and you will be logged out.
        </p>
        {error ? <p className="auth-feedback error" role="alert">{error}</p> : null}
        <div className="account-delete-actions">
          <button
            type="button"
            className="secondary-link-button"
            onClick={() => dialogRef.current?.close()}
            disabled={isDeleting}
          >
            Cancel
          </button>
          <button
            type="button"
            className="danger-button"
            onClick={() => void deleteAccount()}
            disabled={isDeleting}
          >
            {isDeleting ? "Deleting..." : "Confirm deletion"}
          </button>
        </div>
      </dialog>
    </section>
  );
}
