UPDATE "Driver"
SET "verified" = false,
    "verificationStatus" = 'PENDING'
WHERE "verificationStatus" = 'APPROVED'
  AND (
    "nationalId" IS NULL OR BTRIM("nationalId") = ''
    OR "licenseNumber" IS NULL OR BTRIM("licenseNumber") = ''
    OR "licensePhotoUrl" IS NULL OR "idPhotoUrl" IS NULL
  );
