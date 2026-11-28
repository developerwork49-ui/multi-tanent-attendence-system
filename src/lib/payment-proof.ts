/*
 * Payment proof files (receipt photo, screenshot or PDF) uploaded with a
 * payment submission. Stored in the database next to the submission; they
 * do not count toward a school's storage quota (they are billing records).
 */

export const MAX_PROOF_BYTES = 2 * 1024 * 1024;

export type ProofType = "image/jpeg" | "image/png" | "image/webp" | "application/pdf";

/** Detects the real file type from its first bytes (the file name and browser type are not trusted). */
export function sniffProofType(buf: Uint8Array): ProofType | null {
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf.length > 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return "image/png";
  if (buf.length > 12 && String.fromCharCode(...buf.slice(0, 4)) === "RIFF" && String.fromCharCode(...buf.slice(8, 12)) === "WEBP") return "image/webp";
  if (buf.length > 5 && String.fromCharCode(...buf.slice(0, 5)) === "%PDF-") return "application/pdf";
  return null;
}

export type ProofResult = { ok: true; proof: { data: Uint8Array<ArrayBuffer>; contentType: ProofType } | null } | { ok: false; error: string };

/** Reads the optional "proof" file from a form. No file = no proof (allowed). */
export async function readProof(formData: FormData): Promise<ProofResult> {
  const file = formData.get("proof");
  if (!(file instanceof File) || file.size === 0) return { ok: true, proof: null };
  if (file.size > MAX_PROOF_BYTES) return { ok: false, error: "The proof file is too large (maximum 2 MB)." };
  const data = new Uint8Array(await file.arrayBuffer());
  const contentType = sniffProofType(data);
  if (!contentType) return { ok: false, error: "The proof must be a photo (JPG, PNG, WebP) or a PDF." };
  return { ok: true, proof: { data, contentType } };
}
