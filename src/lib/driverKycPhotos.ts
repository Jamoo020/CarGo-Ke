import { AppError } from "../errors/AppError";

export function parseDriverKycPhotoUrls(value: string | null | undefined): string[] {
  if (!value?.trim()) {
    return [];
  }

  if (!value.trimStart().startsWith("[")) {
    return [value];
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new AppError("Stored driver verification photo metadata is invalid", 500);
  }

  if (!Array.isArray(parsed) || parsed.some((url) => typeof url !== "string" || !url)) {
    throw new AppError("Stored driver verification photo metadata is invalid", 500);
  }

  return parsed;
}
