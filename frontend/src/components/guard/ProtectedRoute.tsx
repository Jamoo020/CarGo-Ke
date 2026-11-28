import { Navigate, Outlet, useLocation } from "react-router-dom";
import { useAuth } from "../../hooks/useAuth";

export default function ProtectedRoute({
  unauthenticatedRedirectTo = "/login",
}: {
  unauthenticatedRedirectTo?: string;
}) {
  const { isAuthenticated, isLoading } = useAuth();
  const location = useLocation();

  if (isLoading) {
    return (
      <section className="screen-card">
        <h1>Loading…</h1>
        <p>Checking your authentication state.</p>
      </section>
    );
  }

  if (!isAuthenticated) {
    return <Navigate to={unauthenticatedRedirectTo} replace state={{ from: location.pathname }} />;
  }

  return <Outlet />;
}
