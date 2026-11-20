import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import DriverWalletPage from "../pages/DriverWalletPage";

const { mockGetTripWallet, mockListTrips } = vi.hoisted(() => ({
  mockGetTripWallet: vi.fn(),
  mockListTrips: vi.fn(),
}));

vi.mock("../lib/driver", () => ({
  getTripWallet: (...args: unknown[]) => mockGetTripWallet(...args),
  listTrips: (...args: unknown[]) => mockListTrips(...args),
  releaseDriverFunds: vi.fn(),
}));

function renderWalletPage() {
  return render(
    <MemoryRouter>
      <DriverWalletPage />
    </MemoryRouter>,
  );
}

describe("DriverWalletPage installment schedule", () => {
  beforeEach(() => {
    mockGetTripWallet.mockReset();
    mockListTrips.mockReset();
    mockListTrips.mockResolvedValue({
      data: [{ id: "trip-1", status: "TRIP_ACTIVE" }],
    });
  });

  it("displays the backend-provided first and final release amounts", async () => {
    mockGetTripWallet.mockResolvedValue({
      data: {
        id: "wallet-1",
        tripId: "trip-1",
        driverFee: 1500.55,
        firstRelease: 450.17,
        finalRelease: 1050.38,
        releaseAccountingVersion: 2,
        driverCompensationReleased: 0,
        driverCompensationRemaining: 1500.55,
        transactions: [],
        trip: { status: "TRIP_ACTIVE", payment: { status: "CONFIRMED" } },
      },
    });

    renderWalletPage();

    expect(await screen.findByText("KSh 450.17 · Pending")).toBeInTheDocument();
    expect(screen.getByText("KSh 1050.38 · Pending")).toBeInTheDocument();
  });

  it("labels calculated legacy installment values as unreconciled schedule only", async () => {
    mockGetTripWallet.mockResolvedValue({
      data: {
        id: "wallet-legacy",
        tripId: "trip-1",
        driverFee: 1500.55,
        firstRelease: 450.17,
        finalRelease: 1050.38,
        releaseAccountingVersion: 1,
        transactions: [
          { id: "transaction-1", type: "DRIVER_FIRST_RELEASE", amount: 450.17 },
        ],
        trip: { status: "TRIP_ACTIVE", payment: { status: "CONFIRMED" } },
      },
    });

    renderWalletPage();

    expect(await screen.findByText("Calculated first installment schedule (30%)")).toBeInTheDocument();
    expect(screen.getByText("KSh 450.17 · Schedule only · not reconciled")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(/historical release accounting/i);
    expect(screen.queryByText("KSh 450.17 · Credited")).not.toBeInTheDocument();
  });
});
