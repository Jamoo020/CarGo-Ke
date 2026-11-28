import { apiPost } from "./api";
import { DisputeResponse } from "../types/customer";

export function uploadDisputeEvidence(disputeId: string, file: File) {
  const formData = new FormData();
  formData.append("file", file);
  return apiPost<DisputeResponse>(`/api/disputes/${disputeId}/evidence`, formData);
}
