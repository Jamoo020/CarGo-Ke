import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

const { mockLoadGoogleMaps, mockGeocode } = vi.hoisted(() => ({
  mockLoadGoogleMaps: vi.fn(),
  mockGeocode: vi.fn(),
}));

vi.mock("../../lib/google", () => ({
  loadGoogleMaps: mockLoadGoogleMaps,
}));

vi.mock("./Map", () => ({
  default: ({ onClick }: { onClick?: (latitude: number, longitude: number) => void }) => (
    <button type="button" onClick={() => onClick?.(-4.0435, 39.6682)}>
      Drop map pin
    </button>
  ),
}));

describe("LocationPicker map pin address fallback", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllEnvs();
    vi.resetModules();
    vi.clearAllMocks();
    Reflect.deleteProperty(window, "google");
  });

  it("uses the typed address immediately and replaces it when reverse geocoding resolves", async () => {
    vi.stubEnv("VITE_MAP_PROVIDER", "google");
    mockLoadGoogleMaps.mockResolvedValue({
      isAvailable: true,
      isDevelopmentMode: false,
      google: {
        maps: {
          Geocoder: class {
            geocode(request: unknown, callback: unknown) {
              mockGeocode(request, callback);
            }
          },
        },
      },
    });
    Object.defineProperty(window, "google", {
      configurable: true,
      value: {
        maps: {
          Geocoder: class {
            geocode(request: unknown, callback: unknown) {
              mockGeocode(request, callback);
            }
          },
        },
      },
    });

    const { default: LocationPicker } = await import("./LocationPicker");
    const onSelect = vi.fn();
    const user = userEvent.setup();

    render(
      <LocationPicker
        label="Pickup"
        placeholder="Search pickup location..."
        onSelect={onSelect}
      />,
    );

    await waitFor(() => expect(mockLoadGoogleMaps).toHaveBeenCalled());
    await user.type(screen.getByPlaceholderText("Search pickup location..."), "Mombasa");
    await user.click(screen.getByRole("button", { name: "Drop map pin" }));

    expect(onSelect).toHaveBeenLastCalledWith({
      address: "Mombasa",
      latitude: -4.0435,
      longitude: 39.6682,
    });

    const geocodeCallback = mockGeocode.mock.calls[0][1] as (
      results: Array<{ formatted_address: string }>,
      status: string,
    ) => void;
    act(() => geocodeCallback([{ formatted_address: "Mombasa, Kenya" }], "OK"));

    expect(onSelect).toHaveBeenLastCalledWith({
      address: "Mombasa, Kenya",
      latitude: -4.0435,
      longitude: 39.6682,
    });
  });
});
