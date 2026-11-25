import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import App from "../app/App";
import { AuthProvider } from "../app/providers/AuthProvider";
import LoginPage from "../pages/LoginPage";
import RegisterPage from "../pages/RegisterPage";
import ProtectedRoute from "../components/guard/ProtectedRoute";
import RoleRoute from "../components/guard/RoleRoute";
import AccountSettingsPage from "../pages/AccountSettingsPage";
import { clearToken } from "../lib/storage";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mockLogin = vi.fn();
const mockRegister = vi.fn();
const mockGetCurrentUser = vi.fn();

vi.mock("../lib/auth", async () => {
  const actual = await vi.importActual<typeof import("../lib/auth")>("../lib/auth");
  return {
    ...actual,
    login: (...args: Parameters<typeof actual.login>) => mockLogin(...args),
    register: (...args: Parameters<typeof actual.register>) => mockRegister(...args),
    getCurrentUser: (...args: Parameters<typeof actual.getCurrentUser>) => mockGetCurrentUser(...args),
  };
});

beforeEach(() => {
  clearToken();
  mockLogin.mockReset();
  mockRegister.mockReset();
  mockGetCurrentUser.mockReset();
  mockGetCurrentUser.mockResolvedValue({
    data: {
      id: "u1",
      email: "customer@example.com",
      fullName: "Customer User",
      role: "CUSTOMER",
      accountStatus: "ACTIVE",
      createdAt: "2024-01-01T00:00:00.000Z",
      updatedAt: "2024-01-01T00:00:00.000Z",
    },
  });
  localStorage.clear();
});

describe("frontend auth flows", () => {
  it("successful login stores token and renders user state", async () => {
    mockLogin.mockResolvedValue({
      data: {
        token: "test-token",
        user: {
          id: "u1",
          email: "customer@example.com",
          fullName: "Customer User",
          role: "CUSTOMER",
          accountStatus: "ACTIVE",
          createdAt: "2024-01-01T00:00:00.000Z",
          updatedAt: "2024-01-01T00:00:00.000Z",
        },
      },
    });

    render(
      <MemoryRouter initialEntries={['/login']}>
        <AuthProvider>
          <Routes>
            <Route path="/login" element={<LoginPage />} />
            <Route path="/customer" element={<div>customer page</div>} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    );

    await userEvent.type(screen.getByLabelText(/email/i), "customer@example.com");
    await userEvent.type(screen.getByLabelText("Password"), "Password123!");
    await userEvent.click(screen.getByRole("button", { name: /log.?in/i }));

    await waitFor(() => {
      expect(localStorage.getItem("cargo_kenya_token")).toBe("test-token");
    });
  }, 10000);

  it("invalid login shows backend error", async () => {
    mockLogin.mockRejectedValue({ error: "Invalid credentials" });

    render(
      <MemoryRouter initialEntries={['/login']}>
        <AuthProvider>
          <Routes>
            <Route path="/login" element={<LoginPage />} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    );

    await userEvent.type(screen.getByLabelText(/email/i), "bad@example.com");
    await userEvent.type(screen.getByLabelText("Password"), "wrongpassword");
    await userEvent.click(screen.getByRole("button", { name: /log.?in/i }));

    await waitFor(() => {
      expect(screen.getByText("Invalid credentials")).toBeInTheDocument();
    });
  }, 15000);

  it("token storage persists and logout clears it", async () => {
    localStorage.setItem("cargo_kenya_token", "stored-token");
    mockGetCurrentUser.mockResolvedValue({
      data: {
        id: "u1",
        email: "customer@example.com",
        fullName: "Customer User",
        role: "CUSTOMER",
        accountStatus: "ACTIVE",
        createdAt: "2024-01-01T00:00:00.000Z",
        updatedAt: "2024-01-01T00:00:00.000Z",
      },
    });

    render(
      <MemoryRouter initialEntries={['/customer']}>
        <App />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: /Good (morning|afternoon|evening).*Customer User/i })).toBeInTheDocument();
    });

    const logoutButton = screen.getByRole("button", { name: /logout/i });
    await userEvent.click(logoutButton);
    expect(localStorage.getItem("cargo_kenya_token")).toBeNull();
  });

  it("/me success populates authenticated user", async () => {
    localStorage.setItem("cargo_kenya_token", "stored-token");
    mockGetCurrentUser.mockResolvedValue({
      data: {
        id: "u1",
        email: "customer@example.com",
        fullName: "Customer User",
        role: "CUSTOMER",
        accountStatus: "ACTIVE",
        createdAt: "2024-01-01T00:00:00.000Z",
        updatedAt: "2024-01-01T00:00:00.000Z",
      },
    });

    render(
      <MemoryRouter initialEntries={['/customer']}>
        <AuthProvider>
          <Routes>
            <Route element={<ProtectedRoute />}>
              <Route path="/customer" element={<div>customer page</div>} />
            </Route>
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText("customer page")).toBeInTheDocument();
    });
  });

  it("/me 401 clears token", async () => {
    localStorage.setItem("cargo_kenya_token", "expired-token");
    mockGetCurrentUser.mockRejectedValue({ status: "401", error: "Invalid or expired token" });

    render(
      <MemoryRouter initialEntries={['/customer']}>
        <AuthProvider>
          <Routes>
            <Route element={<ProtectedRoute />}>
              <Route path="/customer" element={<div>customer page</div>} />
            </Route>
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(localStorage.getItem("cargo_kenya_token")).toBeNull();
    });
  });

  it("protected route redirects unauthenticated users", async () => {
    render(
      <MemoryRouter initialEntries={['/customer']}>
        <AuthProvider>
          <Routes>
            <Route path="/login" element={<div>login route</div>} />
            <Route element={<ProtectedRoute />}>
              <Route path="/customer" element={<div>customer page</div>} />
            </Route>
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText("login route")).toBeInTheDocument();
    });
  });

  it("customer cannot access admin role route", async () => {
    localStorage.setItem("cargo_kenya_token", "stored-token");
    mockGetCurrentUser.mockResolvedValue({
      data: {
        id: "u1",
        email: "customer@example.com",
        fullName: "Customer User",
        role: "CUSTOMER",
        accountStatus: "ACTIVE",
        createdAt: "2024-01-01T00:00:00.000Z",
        updatedAt: "2024-01-01T00:00:00.000Z",
      },
    });

    render(
      <MemoryRouter initialEntries={['/admin']}>
        <AuthProvider>
          <Routes>
            <Route path="/unauthorized" element={<div>Unauthorized</div>} />
            <Route element={<ProtectedRoute />}>
              <Route path="/admin" element={<RoleRoute allowedRoles={["ADMIN"]}><div>admin page</div></RoleRoute>} />
            </Route>
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText("Unauthorized")).toBeInTheDocument();
    });
  });

  it("admin can access admin role route", async () => {
    localStorage.setItem("cargo_kenya_token", "stored-token");
    mockGetCurrentUser.mockResolvedValue({
      data: {
        id: "u1",
        email: "admin@example.com",
        fullName: "Admin User",
        role: "ADMIN",
        accountStatus: "ACTIVE",
        createdAt: "2024-01-01T00:00:00.000Z",
        updatedAt: "2024-01-01T00:00:00.000Z",
      },
    });

    render(
      <MemoryRouter initialEntries={['/admin']}>
        <AuthProvider>
          <Routes>
            <Route element={<ProtectedRoute />}>
              <Route path="/admin" element={<RoleRoute allowedRoles={["ADMIN"]}><div>admin page</div></RoleRoute>} />
            </Route>
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText("admin page")).toBeInTheDocument();
    });
  });

  it("shows role-aware navigation for authenticated customers", async () => {
    localStorage.setItem("cargo_kenya_token", "stored-token");
    mockGetCurrentUser.mockResolvedValue({
      data: {
        id: "u1",
        email: "customer@example.com",
        fullName: "Customer User",
        role: "CUSTOMER",
        accountStatus: "ACTIVE",
        createdAt: "2024-01-01T00:00:00.000Z",
        updatedAt: "2024-01-01T00:00:00.000Z",
      },
    });

    render(
      <MemoryRouter initialEntries={['/customer']}>
        <App />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: /Good (morning|afternoon|evening).*Customer User/i })).toBeInTheDocument();
    });

    expect(screen.getByRole("link", { name: /^Home$/i })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /^Requests$/i })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /users/i })).not.toBeInTheDocument();
  });

  it("shows the unauthorized screen with a dashboard link for authenticated users", async () => {
    localStorage.setItem("cargo_kenya_token", "stored-token");
    mockGetCurrentUser.mockResolvedValue({
      data: {
        id: "u1",
        email: "customer@example.com",
        fullName: "Customer User",
        role: "CUSTOMER",
        accountStatus: "ACTIVE",
        createdAt: "2024-01-01T00:00:00.000Z",
        updatedAt: "2024-01-01T00:00:00.000Z",
      },
    });

    render(
      <MemoryRouter initialEntries={['/unauthorized']}>
        <App />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText(/You are signed in as/i)).toBeInTheDocument();
    });

    expect(screen.getByRole("link", { name: /Back to Dashboard/i })).toHaveAttribute("href", "/customer");
  });

  it("registration behavior matches backend contract", async () => {
    mockRegister.mockResolvedValue({
      data: {
        id: "u1",
        email: "driver@example.com",
        fullName: "Driver User",
        role: "DRIVER",
        accountStatus: "ACTIVE",
        createdAt: "2024-01-01T00:00:00.000Z",
        updatedAt: "2024-01-01T00:00:00.000Z",
      },
    });

    render(
      <MemoryRouter initialEntries={['/register']}>
        <Routes>
          <Route path="/register" element={<RegisterPage />} />
        </Routes>
      </MemoryRouter>,
    );

    await userEvent.type(screen.getByLabelText(/full name/i), "Driver User");
    await userEvent.type(screen.getByLabelText(/email/i), "driver@example.com");
    await userEvent.type(screen.getByLabelText("Password"), "Password123!");
    await userEvent.click(screen.getByRole("radio", { name: /transporter/i }));
    await userEvent.type(screen.getByLabelText(/mobile phone number/i), "0712345678");
    await userEvent.click(screen.getByRole("button", { name: /create account/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "You must accept the Privacy Policy and Terms of Service to register.",
    );
    expect(mockRegister).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole("checkbox"));
    await userEvent.click(screen.getByRole("button", { name: /create account/i }));

    await waitFor(() => {
      expect(mockRegister).toHaveBeenCalledWith({
        email: "driver@example.com",
        password: "Password123!",
        fullName: "Driver User",
        phoneNumber: "254712345678",
        role: "DRIVER",
        acceptedTerms: true,
      });
    });
  }, 15000);

  it("shows account deletion in navigation and logs out after confirmed deletion", async () => {
    localStorage.setItem("cargo_kenya_token", "stored-token");
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 204,
      text: async () => "",
    });
    vi.stubGlobal("fetch", fetchMock);

    const dialogPrototype = HTMLDialogElement.prototype;
    const originalShowModal = Object.getOwnPropertyDescriptor(dialogPrototype, "showModal");
    const originalClose = Object.getOwnPropertyDescriptor(dialogPrototype, "close");
    Object.defineProperty(dialogPrototype, "showModal", {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.setAttribute("open", "");
      },
    });
    Object.defineProperty(dialogPrototype, "close", {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.removeAttribute("open");
      },
    });

    try {
      render(
        <MemoryRouter initialEntries={["/account"]}>
          <App />
        </MemoryRouter>,
      );

      expect(await screen.findByRole("heading", { name: "Danger Zone" })).toBeInTheDocument();
      expect(screen.getByRole("link", { name: "Account" })).toHaveAttribute("href", "/account");

      await userEvent.click(screen.getByRole("button", { name: "Delete My Account" }));
      expect(screen.getByRole("dialog")).toHaveTextContent(
        "Are you sure? This will anonymize your data and you will be logged out.",
      );
      await userEvent.click(screen.getByRole("button", { name: "Confirm deletion" }));

      await waitFor(() => {
        expect(screen.getAllByRole("link", { name: /Request vehicle transport/i }).length).toBeGreaterThan(0);
      });
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining("/api/users/me"),
        expect.objectContaining({
          method: "DELETE",
          headers: expect.any(Headers),
        }),
      );
      expect(localStorage.getItem("cargo_kenya_token")).toBeNull();
    } finally {
      vi.unstubAllGlobals();
      if (originalShowModal) {
        Object.defineProperty(dialogPrototype, "showModal", originalShowModal);
      } else {
        Reflect.deleteProperty(dialogPrototype, "showModal");
      }
      if (originalClose) {
        Object.defineProperty(dialogPrototype, "close", originalClose);
      } else {
        Reflect.deleteProperty(dialogPrototype, "close");
      }
    }
  });

  it("clears an inactive session when the authenticated user endpoint rejects it", async () => {
    localStorage.setItem("cargo_kenya_token", "stored-token");
    mockGetCurrentUser.mockRejectedValue({ status: "401", error: "Unauthorized" });

    render(
      <MemoryRouter initialEntries={['/customer']}>
        <AuthProvider>
          <Routes>
            <Route path="/login" element={<div>login route</div>} />
            <Route element={<ProtectedRoute />}>
              <Route path="/customer" element={<RoleRoute allowedRoles={["CUSTOMER"]}><div>customer page</div></RoleRoute>} />
            </Route>
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText("login route")).toBeInTheDocument();
    });
    expect(localStorage.getItem("cargo_kenya_token")).toBeNull();
  });
});
