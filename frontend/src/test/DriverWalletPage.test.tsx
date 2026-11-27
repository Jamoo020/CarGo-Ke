import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import DriverWalletPage from "../pages/DriverWalletPage";

const { mockGetMyDriverWallet, mockGetTripWallet, mockListTrips, mockWithdrawDriverFunds } = vi.hoisted(() => ({
  mockGetMyDriverWallet: vi.fn(),
  mockGetTripWallet: vi.fn(),
  mockListTrips: vi.fn(),
  mockWithdrawDriverFunds: vi.fn(),
}));

vi.mock("../lib/driver", () => ({
  getMyDriverWallet: (...args: unknown[]) => mockGetMyDriverWallet(...args),
  getTripWallet: (...args: unknown[]) => mockGetTripWallet(...args),
  listTrips: (...args: unknown[]) => mockListTrips(...args),
  releaseDriverFunds: vi.fn(),
  withdrawDriverFunds: (...args: unknown[]) => mockWithdrawDriverFunds(...args),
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
    mockGetMyDriverWallet.mockReset();
    mockGetTripWallet.mockReset();
    mockListTrips.mockReset();
    mockWithdrawDriverFunds.mockReset();
    mockGetMyDriverWallet.mockResolvedValue({
      data: { availableBalance: 0, pendingBalance: 0, totalEarned: 0, withdrawals: [] },
    });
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

    expect(await screen.findByText("First release")).toBeInTheDocument();
    const firstReleaseRow = screen.getByText("First release").closest<HTMLElement>(".driver-wallet-breakdown-row");
    const finalReleaseRow = screen.getByText("Final release").closest<HTMLElement>(".driver-wallet-breakdown-row");

    expect(firstReleaseRow).not.toBeNull();
    expect(finalReleaseRow).not.toBeNull();
    expect(within(firstReleaseRow!).getByText("KSh 450.17")).toBeInTheDocument();
    expect(within(firstReleaseRow!).getByText("Pending")).toBeInTheDocument();
    expect(within(finalReleaseRow!).getByText("KSh 1050.38")).toBeInTheDocument();
    expect(within(finalReleaseRow!).getByText("Pending")).toBeInTheDocument();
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

    expect(await screen.findByText("First release")).toBeInTheDocument();
    const firstReleaseRow = screen.getByText("First release").closest<HTMLElement>(".driver-wallet-breakdown-row");
    const finalReleaseRow = screen.getByText("Final release").closest<HTMLElement>(".driver-wallet-breakdown-row");

    expect(firstReleaseRow).not.toBeNull();
    expect(finalReleaseRow).not.toBeNull();
    expect(within(firstReleaseRow!).getByText("KSh 450.17")).toBeInTheDocument();
    expect(within(firstReleaseRow!).getByText("Schedule only")).toBeInTheDocument();
    expect(within(finalReleaseRow!).getByText("KSh 1050.38")).toBeInTheDocument();
    expect(within(finalReleaseRow!).getByText("Schedule only")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(/historical release accounting/i);
    expect(within(firstReleaseRow!).queryByText("Credited")).not.toBeInTheDocument();
  });

  it("uses the authoritative driver wallet balance instead of summing trip releases", async () => {
    mockGetMyDriverWallet.mockResolvedValue({
      data: { availableBalance: 77.25, pendingBalance: 10, totalEarned: 100, withdrawals: [] },
    });
    mockGetTripWallet.mockResolvedValue({
      data: {
        id: "wallet-1",
        tripId: "trip-1",
        firstRelease: 50,
        finalRelease: 50,
        releaseAccountingVersion: 2,
        driverCompensationReleased: 100,
        driverCompensationRemaining: 0,
        transactions: [],
        trip: { status: "COMPLETED", payment: { status: "CONFIRMED" } },
      },
    });

    renderWalletPage();

    expect(await screen.findByText("KSh 77.25")).toBeInTheDocument();
    expect(screen.getByText("KSh 10.00")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /withdraw to m-pesa/i })).toBeEnabled();
  });

  it("submits a withdrawal from the modal and displays the persisted payout status", async () => {
    vi.stubGlobal("crypto", { randomUUID: () => "withdrawal-request-1234" });
    mockGetMyDriverWallet.mockResolvedValue({
      data: {
        availableBalance: 1000,
        pendingBalance: 0,
        totalEarned: 1000,
        withdrawals: [],
      },
    });
    mockWithdrawDriverFunds.mockResolvedValue({
      data: {
        id: "withdrawal-1",
        amount: 250,
        mpesaPayoutStatus: "SUBMITTED",
        note: "M-Pesa driver withdrawal",
      },
    });
    const user = userEvent.setup();

    renderWalletPage();

    await user.click(await screen.findByRole("button", { name: /withdraw to m-pesa/i }));
    await user.type(screen.getByLabelText(/amount \(ksh\)/i), "250");
    await user.type(screen.getByLabelText(/m-pesa phone number/i), "0712345678");
    await user.click(screen.getByRole("button", { name: /request withdrawal/i }));

    await waitFor(() => {
      expect(mockWithdrawDriverFunds).toHaveBeenCalledWith({
        amount: 250,
        phoneNumber: "0712345678",
        idempotencyKey: "withdrawal-request-1234",
      });
    });
    expect(await screen.findByRole("status")).toHaveTextContent(/accepted.*funds remain reserved/i);
    expect(mockGetMyDriverWallet).toHaveBeenCalledTimes(2);
  });

  it("disables new withdrawals while an earlier payout is unresolved", async () => {
    mockGetMyDriverWallet.mockResolvedValue({
      data: {
        availableBalance: 750,
        pendingBalance: 0,
        totalEarned: 1000,
        withdrawals: [{
          id: "withdrawal-pending",
          amount: 250,
          mpesaPayoutStatus: "UNKNOWN",
          createdAt: "2026-11-27T00:00:00Z",
        }],
      },
    });

    renderWalletPage();

    expect(await screen.findByRole("button", { name: /withdrawal processing/i })).toBeDisabled();
    expect(screen.getByRole("status")).toHaveTextContent(/awaiting reconciliation/i);
  });
});
