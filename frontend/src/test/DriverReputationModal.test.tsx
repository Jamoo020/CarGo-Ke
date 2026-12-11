import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import DriverReputationModal from "../components/drivers/DriverReputationModal";

const { mockGetDriverReputation } = vi.hoisted(() => ({
  mockGetDriverReputation: vi.fn(),
}));

vi.mock("../lib/customer", () => ({
  getDriverReputation: mockGetDriverReputation,
}));

afterEach(() => cleanup());

beforeEach(() => {
  mockGetDriverReputation.mockReset();
});

describe("DriverReputationModal", () => {
  it("shows completed vehicle history and customer reviews", async () => {
    mockGetDriverReputation.mockResolvedValue({
      data: {
        driverId: "driver-1",
        averageRating: 4.5,
        totalReviews: 1,
        totalCompletedTrips: 12,
        completedTrips: [
          { id: "trip-1", vehicleDetail: { make: "Toyota", model: "Prado", year: 2020 } },
        ],
        reviews: [
          {
            id: "review-1",
            rating: 5,
            comment: "Handled the car with care.",
            createdAt: "2026-12-01T10:00:00.000Z",
            customer: { fullName: "John D." },
          },
        ],
      },
    });

    render(
      <DriverReputationModal
        driverId="driver-1"
        driverName="Test Driver"
        onClose={vi.fn()}
      />,
    );

    expect(await screen.findByText("Toyota Prado (2020)")).toBeInTheDocument();
    expect(screen.getByText("12")).toBeInTheDocument();
    expect(screen.getByText("Handled the car with care.", { exact: false })).toBeInTheDocument();
    expect(screen.getByText("John D.")).toBeInTheDocument();
    expect(mockGetDriverReputation).toHaveBeenCalledWith("driver-1");
  });

  it("shows empty states when the driver has no completed trips or reviews", async () => {
    mockGetDriverReputation.mockResolvedValue({
      data: {
        driverId: "driver-2",
        averageRating: null,
        totalReviews: 0,
        totalCompletedTrips: 0,
        completedTrips: [],
        reviews: [],
      },
    });

    render(
      <DriverReputationModal
        driverId="driver-2"
        driverName="New Driver"
        onClose={vi.fn()}
      />,
    );

    expect(await screen.findByText("No completed vehicle deliveries yet.")).toBeInTheDocument();
    expect(screen.getByText("No customer reviews yet.")).toBeInTheDocument();
    expect(screen.getByText("No ratings yet")).toBeInTheDocument();
  });

  it("displays API errors instead of hiding them", async () => {
    mockGetDriverReputation.mockRejectedValue({ error: "Driver not found" });

    render(
      <DriverReputationModal
        driverId="missing-driver"
        driverName="Driver"
        onClose={vi.fn()}
      />,
    );

    expect(await screen.findByRole("alert")).toHaveTextContent("Driver not found");
  });
});
