import { useEffect, useRef } from 'react';

export interface ServerSentEvent<T = unknown> {
  type: string
  data: T
  id?: string
}

export type UseSSEOptions<T> = {
  url: string | null
  enabled?: boolean
  onEvent: (event: ServerSentEvent<T>) => void
  onError?: (error: unknown) => void
};

export function useSSE<T>({ url, enabled = true, onEvent, onError }: UseSSEOptions<T>): void {
  const onEventRef = useRef(onEvent);
  const onErrorRef = useRef(onError);
  onEventRef.current = onEvent;
  onErrorRef.current = onError;

  useEffect(() => {
    if (!enabled || !url) return;

    let disposed = false;
    let retryCount = 0;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let controller: AbortController | undefined;

    const scheduleReconnect = () => {
      if (disposed || retryTimer) return;
      const delay = Math.min(30_000, 1_000 * 2 ** Math.min(retryCount, 5));
      retryCount += 1;
      retryTimer = setTimeout(() => {
        retryTimer = undefined;
        run();
      }, delay);
    };

    const connect = async (): Promise<void> => {
      if (disposed) return;
      const currentController = new AbortController();
      controller = currentController;
      try {
        const response = await fetch(url, {
          headers: { Accept: 'text/event-stream' },
          credentials: 'include',
          signal: currentController.signal,
        });
        if (!await handleResponse(response, onErrorRef.current)) return;

        const duration = await readEventStream<T>(response, currentController.signal, (event) => onEventRef.current(event));
        if (disposed || currentController.signal.aborted) return;
        if (duration >= 30_000) retryCount = 0;
        scheduleReconnect();
      }
      finally {
        if (controller === currentController) controller = undefined;
        if (!currentController.signal.aborted) currentController.abort();
      }
    };

    function run(): void {
      void connect().catch((error: unknown) => {
        if (!disposed && !controller?.signal.aborted) {
          onErrorRef.current?.(error);
          scheduleReconnect();
        }
      });
    }

    run();
    return () => {
      disposed = true;
      controller?.abort();
      if (retryTimer) clearTimeout(retryTimer);
    };
  }, [enabled, url]);
}

async function readEventStream<T>(response: Response, signal: AbortSignal, onEvent: (event: ServerSentEvent<T>) => void): Promise<number> {
  if (!response.body) throw new Error('SSE response body is unavailable.');
  const connectedAt = Date.now();
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  const eventBoundary = /(?:\r\n|\n|\r)(?:\r\n|\n|\r)/;
  let buffer = '';

  try {
    while (!signal.aborted) {
      let result: ReadableStreamReadResult<string>;
      try {
        result = await reader.read();
      }
      catch (error) {
        const duration = Date.now() - connectedAt;
        if (duration >= 30_000) return duration;
        throw error;
      }
      const { done, value } = result;
      if (done) return Date.now() - connectedAt;
      buffer += value;
      let boundary: RegExpExecArray | null;
      while ((boundary = eventBoundary.exec(buffer))) {
        const chunk = buffer.slice(0, boundary.index);
        buffer = buffer.slice(boundary.index + boundary[0].length);
        const event = parseEvent<T>(chunk);
        if (event) onEvent(event);
      }
    }
  }
  finally {
    reader.releaseLock();
  }

  return 0;
}

async function handleResponse(response: Response, onError?: (error: unknown) => void): Promise<boolean> {
  if (response.status === 204) return false;
  if (response.status === 401 || response.status === 403) {
    await response.body?.cancel();
    onError?.(new Error(`SSE connection failed with status ${response.status}`));
    if (response.status === 401) window.dispatchEvent(new Event('auth-session-expired'));
    return false;
  }
  if (!response.ok) throw new Error(`SSE connection failed with status ${response.status}`);
  return true;
}

function parseEvent<T>(chunk: string): ServerSentEvent<T> | undefined {
  const lines = chunk.split(/\r\n|\r|\n/);
  let type = 'message';
  let id: string | undefined;
  const data: string[] = [];
  for (const line of lines) {
    if (line.startsWith('event:')) type = line.slice(6).trim();
    else if (line.startsWith('id:')) id = line.slice(3).trim();
    else if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
  }
  if (data.length === 0) return undefined;
  const rawData = data.join('\n');
  let parsedData: T;
  try {
    parsedData = JSON.parse(rawData) as T;
  }
  catch {
    parsedData = rawData as T;
  }
  return { type, id, data: parsedData };
}
