/**
 * Save a blob response as a file.
 *
 * Needed because the PDF endpoints are authenticated: a plain <a href> sends no
 * Authorization header and comes back 401, so the file is fetched through the
 * API client and handed to the browser here.
 */
export function downloadBlob(data: Blob, filename: string): void {
  const url = window.URL.createObjectURL(data);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Revoked on the next tick: revoking immediately cancels the download in Safari.
  setTimeout(() => window.URL.revokeObjectURL(url), 0);
}
