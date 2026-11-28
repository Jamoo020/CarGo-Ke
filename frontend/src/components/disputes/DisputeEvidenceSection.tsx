import InspectionEvidenceGallery from "../trips/InspectionEvidenceGallery";

interface DisputeEvidenceSectionProps {
  photoUrls?: string[] | null;
  canUpload?: boolean;
  uploading?: boolean;
  error?: string | null;
  onUpload?: (file: File) => void;
}

export default function DisputeEvidenceSection({
  photoUrls,
  canUpload = false,
  uploading = false,
  error,
  onUpload,
}: DisputeEvidenceSectionProps) {
  function handleFileChange(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (file) onUpload?.(file);
  }

  return (
    <section className="dispute-evidence-section" aria-label="Dispute evidence">
      <h4>Evidence photos</h4>
      <InspectionEvidenceGallery photoUrls={photoUrls} title="Dispute" />
      {canUpload && onUpload ? (
        <label className="secondary-button" style={{ display: "inline-flex", marginTop: 12, cursor: uploading ? "wait" : "pointer" }}>
          {uploading ? "Uploading evidence…" : "Upload evidence"}
          <input
            type="file"
            accept="image/jpeg,image/png,image/webp"
            aria-label="Upload dispute evidence"
            disabled={uploading}
            onChange={handleFileChange}
            style={{ display: "none" }}
          />
        </label>
      ) : null}
      {error ? <div className="error-box" role="alert" style={{ marginTop: 8 }}>{error}</div> : null}
    </section>
  );
}
