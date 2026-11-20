import { AppError } from "../errors/AppError";
import {
  calculateCarGoFee,
  calculateDriverRelease,
  fromCents,
  toCents,
} from "./money";

describe("money helpers", () => {
  it("converts currency values to cents", () => {
    expect(toCents(1500.00)).toBe(150000);
    expect(toCents(1500.555)).toBe(150056);
    expect(toCents(0.1 + 0.2)).toBe(30);
  });

  it.each([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
    "rejects non-finite currency values",
    (value) => {
      let thrown: unknown;
      try {
        toCents(value);
      } catch (error) {
        thrown = error;
      }

      expect(thrown).toBeInstanceOf(AppError);
      expect(thrown).toMatchObject({ message: "Invalid money value", statusCode: 400 });
    },
  );

  it("converts cents back to a currency value", () => {
    expect(fromCents(150000)).toBe(1500.00);
  });

  it("calculates the CarGo fee and booking amount in cents", () => {
    expect(calculateCarGoFee(1500, 200)).toEqual({
      subtotalCents: 170000,
      carGoFeeCents: 11900,
      bookingAmountCents: 181900,
    });

    expect(calculateCarGoFee(1500.50, 200.25)).toEqual({
      subtotalCents: 170075,
      carGoFeeCents: 11905,
      bookingAmountCents: 181980,
    });

    expect(calculateCarGoFee(0, 0)).toEqual({
      subtotalCents: 0,
      carGoFeeCents: 0,
      bookingAmountCents: 0,
    });
  });

  it("splits driver releases without losing cents", () => {
    expect(calculateDriverRelease(1500)).toEqual({
      firstReleaseCents: 45000,
      finalReleaseCents: 105000,
    });

    const fractionalRelease = calculateDriverRelease(1500.55);
    expect(fractionalRelease.firstReleaseCents + fractionalRelease.finalReleaseCents).toBe(150055);

    expect(calculateDriverRelease(0)).toEqual({
      firstReleaseCents: 0,
      finalReleaseCents: 0,
    });
  });
});
