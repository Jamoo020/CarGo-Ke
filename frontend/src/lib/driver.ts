import { apiGet, apiPost } from "./api";
import {
  TransportRequestQuoteResponse,
  TripQueryResponse,
  TripDetailResponse,
  TransportRequestQuote,
  TransportRequestQueryResponse,
} from "../types/customer";

export interface DriverWalletSummary {
  id?: string;
  tripId?: string;
  driverFee?: number;
  firstRelease: number;
  finalRelease: number;
  fuelBudget?: number;
  carGoFee?: number;
  driverAmountReleased?: number;
  driverAmountRemaining?: number;
  driverCompensationReleased?: number;
  driverCompensationRemaining?: number;
  releaseAccountingVersion?: number;
  fuelAllocated?: number;
  fuelSpent?: number;
  fuelPending?: number;
  fuelRemaining?: number;
  fuelAccountingStatus?: string;
  customerPaymentAmount?: number;
  refundAmount?: number;
  trip?: {
    status?: string;
    driverCompletionConfirmedAt?: string | null;
    customerCompletionConfirmedAt?: string | null;
    payment?: { status?: string; amount?: number } | null;
    dispute?: { status?: string } | null;
    refunds?: Array<{ id: string }>;
  };
  transactions?: Array<{ id: string; type: string; amount: number; note?: string | null; createdAt?: string }>;
}

export interface DriverWalletAccount {
  availableBalance: number;
  pendingBalance: number;
  totalEarned: number;
  withdrawals: Array<{
    id: string;
    amount: number;
    note?: string | null;
    mpesaPayoutStatus?: string | null;
    mpesaAmount?: number | null;
    mpesaReceiptNumber?: string | null;
    mpesaFailureReason?: string | null;
    createdAt: string;
  }>;
}

export interface DriverVerificationSummary {
  verificationStatus: "PENDING" | "APPROVED" | "REJECTED" | "SUSPENDED";
  verified: boolean;
  verificationReason: string | null;
  hasSubmittedDocuments: boolean;
}

export function listAvailableRequests() {
  return apiGet<TransportRequestQueryResponse>("/api/transport-requests");
}

export function getMyDriverVerification() {
  return apiGet<{ data: DriverVerificationSummary }>("/api/drivers/me/verification");
}

export function submitDriverVerification(payload: {
  nationalId: string;
  licenseNumber: string;
  licensePhotos: File[];
  idPhotos: File[];
}) {
  const formData = new FormData();
  formData.append("nationalId", payload.nationalId);
  formData.append("licenseNumber", payload.licenseNumber);
  payload.licensePhotos.forEach((photo) => formData.append("licensePhoto", photo));
  payload.idPhotos.forEach((photo) => formData.append("idPhoto", photo));
  return apiPost<{ data: DriverVerificationSummary }>("/api/drivers/verify", formData);
}

export function listMyQuotes() {
  return apiGet<TransportRequestQuoteResponse>("/api/drivers/me/quotes");
}

export function createQuote(transportRequestId: string, payload: { amount: number; fuelBudget?: number; message?: string }) {
  return apiPost<{ data: TransportRequestQuote }>(`/api/transport-requests/${transportRequestId}/quotes`, payload);
}

export function listTrips() {
  return apiGet<TripQueryResponse>("/api/trips");
}

export function getTrip(tripId: string) {
  return apiGet<TripDetailResponse>(`/api/trips/${tripId}`);
}

export function getTripWallet(tripId: string) {
  return apiGet<{ data: DriverWalletSummary }>(`/api/trips/${tripId}/wallet`);
}

export function getMyDriverWallet() {
  return apiGet<{ data: DriverWalletAccount }>("/api/drivers/me/wallet");
}

export function withdrawDriverFunds(payload: {
  amount: number;
  phoneNumber: string;
  idempotencyKey: string;
}) {
  return apiPost<{ data: {
    id: string;
    amount: number;
    mpesaPayoutStatus: string | null;
    mpesaFailureReason?: string | null;
    note?: string | null;
  } }>("/api/drivers/withdraw", payload);
}

export function releaseDriverFunds(tripId: string) {
  return apiPost<{ data: any }>(`/api/trips/${tripId}/wallet/releases`, {});
}

export function confirmTripCompletion(tripId: string) {
  return apiPost<TripDetailResponse>(`/api/trips/${tripId}/completion-confirmations`, {});
}

export function transitionTrip(tripId: string, action: string, payload: any = {}) {
  return apiPost<{ data: any }>(`/api/trips/${tripId}/transitions`, { action, ...payload });
}

export function uploadTripLicensePhoto(tripId: string, file: File) {
  const formData = new FormData();
  formData.append("file", file);
  return apiPost<{ data: { url: string } }>(`/api/trips/${tripId}/license-photo`, formData);
}

export function createInspection(
  tripId: string,
  payload: {
    type: "PICKUP" | "DELIVERY";
    photoUrls: string[];
    odometerPhotoUrl: string;
    odometer?: number;
    fuelLevel?: number;
    vehicleCondition: string;
    damageNotes?: string;
    observations?: string;
    handoverConfirmed: boolean;
  },
) {
  return apiPost<{ data: any }>(`/api/trips/${tripId}/inspections`, payload);
}

export function uploadTripInspectionPhoto(tripId: string, file: File) {
  const formData = new FormData();
  formData.append("files", file);
  return apiPost<{ data: Array<{ url: string }> }>(`/api/trips/${tripId}/inspections/photos`, formData);
}

export function listTripInspections(tripId: string) {
  return apiGet<{ data: any[] }>(`/api/trips/${tripId}/inspections`);
}

export default {};
