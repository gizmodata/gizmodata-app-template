// Read a request body as text, refusing (null) one longer than `maxBytes` without reading the rest.

/**
 * @param {Request} request
 * @param {number} maxBytes
 * @returns {Promise<string | null>} the body, or null when it is (or says it is) over maxBytes
 */
export async function readLimitedText(request, maxBytes) {
  const declared = Number(request.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) return null;
  if (!request.body) return '';
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}
