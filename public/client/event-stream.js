export class StreamDisconnected extends Error {}

// Decode across arbitrary HTTP and UTF-8 chunk boundaries, including heartbeats.
export async function* readEvents(body) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      let chunk;
      try {
        chunk = await reader.read();
      } catch (error) {
        throw new StreamDisconnected('与服务端的连接已断开', { cause: error });
      }
      if (chunk.done) break;
      buffer += decoder.decode(chunk.value, { stream: true });
      let boundary;
      while ((boundary = /\r?\n\r?\n/.exec(buffer))) {
        const block = buffer.slice(0, boundary.index);
        buffer = buffer.slice(boundary.index + boundary[0].length);
        const data = block
          .split(/\r?\n/)
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).trimStart())
          .join('\n');
        if (data) yield JSON.parse(data);
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

// An interrupted POST may already have launched work. Only retry the read-only
// stream after the server has acknowledged the request.
export async function readWithReconnect(response, read, connect, isCurrent, onRetry) {
  for (let attempt = 0; ; attempt++) {
    try {
      if (attempt) response = await connect();
      if (!isCurrent()) return false;
      if (response.status === 204) return true;
      await read(response);
      return false;
    } catch (error) {
      if (!isCurrent()) return false;
      if (!(error instanceof StreamDisconnected) || attempt >= 3) throw error;
      onRetry();
      await new Promise((resolve) => setTimeout(resolve, 400 * 2 ** attempt));
      if (!isCurrent()) return false;
    }
  }
}
