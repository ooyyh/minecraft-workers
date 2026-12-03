export const MAX_JSON_BYTES = 1024;

export class RequestBodyError extends Error {
  constructor(message: string, readonly status: 400 | 413) { super(message); }
}

/** Bound bytes while reading: Content-Length is only an early-rejection hint. */
export async function limitedJSON(request: Request): Promise<Record<string, unknown> | null> {
  if (Number(request.headers.get("Content-Length")) > MAX_JSON_BYTES) {
    await request.body?.cancel().catch(() => undefined);
    throw new RequestBodyError("请求体不能超过 1 KiB", 413);
  }
  if (!request.body) return null;
  const reader = request.body.getReader();
  const bytes = new Uint8Array(MAX_JSON_BYTES);
  let length = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      if (length + part.value.byteLength > MAX_JSON_BYTES) {
        await reader.cancel().catch(() => undefined);
        throw new RequestBodyError("请求体不能超过 1 KiB", 413);
      }
      bytes.set(part.value, length);
      length += part.value.byteLength;
    }
  } catch (error) {
    if (error instanceof RequestBodyError) throw error;
    await reader.cancel().catch(() => undefined);
    throw new RequestBodyError("请求体读取失败，请重试", 400);
  } finally { reader.releaseLock(); }
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, length));
    const value: unknown = JSON.parse(text);
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch { return null; }
}
