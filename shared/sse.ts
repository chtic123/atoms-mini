export type SSEFrame = { event: string; data: string };

// Decode UTF-8 incrementally; SSE lines and JSON may cross arbitrary network chunks.
export async function* readSSE(
  body: ReadableStream<Uint8Array>,
  signal?: AbortSignal,
): AsyncGenerator<SSEFrame> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let event = "message";
  let data: string[] = [];
  let frameSize = 0;
  let ended = false;
  const abort = () => { void reader.cancel().catch(() => {}); };
  signal?.addEventListener("abort", abort, { once: true });
  try {
    while (!ended) {
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
      const chunk = await reader.read();
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
      ended = chunk.done;
      buffer += decoder.decode(chunk.value, { stream: !ended });
      if (buffer.length > 128_000) throw new Error("SSE_FRAME_TOO_LARGE");
      let lineEnd: number;
      while ((lineEnd = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, lineEnd).replace(/\r$/, "");
        buffer = buffer.slice(lineEnd + 1);
        if (line === "") {
          if (data.length) yield { event, data: data.join("\n") };
          event = "message";
          data = [];
          frameSize = 0;
        } else if (!line.startsWith(":")) {
          const colon = line.indexOf(":");
          const field = colon < 0 ? line : line.slice(0, colon);
          let value = colon < 0 ? "" : line.slice(colon + 1);
          if (value.startsWith(" ")) value = value.slice(1);
          if (field === "event") event = value;
          if (field === "data") {
            frameSize += value.length;
            if (frameSize > 128_000) throw new Error("SSE_FRAME_TOO_LARGE");
            data.push(value);
          }
        }
      }
    }
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    // An unfinished frame is not dispatched, per the SSE specification.
  } finally {
    signal?.removeEventListener("abort", abort);
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
