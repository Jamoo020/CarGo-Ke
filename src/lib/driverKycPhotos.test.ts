import { parseDriverKycPhotoUrls } from "./driverKycPhotos";

describe("driver KYC photo URL parsing", () => {
  it("parses JSON URL arrays", () => {
    expect(parseDriverKycPhotoUrls(JSON.stringify(["/front.jpg", "/back.jpg"]))).toEqual([
      "/front.jpg",
      "/back.jpg",
    ]);
  });

  it("treats a legacy plain URL as one existing photo", () => {
    expect(parseDriverKycPhotoUrls("/legacy-photo.jpg")).toEqual(["/legacy-photo.jpg"]);
  });

  it("rejects malformed JSON photo metadata", () => {
    expect(() => parseDriverKycPhotoUrls("[invalid")).toThrow(
      "Stored driver verification photo metadata is invalid",
    );
  });
});
