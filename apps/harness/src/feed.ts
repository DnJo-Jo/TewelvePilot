import type { ClientMessage, DataMode, ServerMessage, WireTick } from '@twelvepilot/protocol';

export type FeedStatus = 'connecting' | 'open' | 'reconnecting' | 'closed';

export interface FeedHandlers {
  onTick(tick: WireTick): void;
  onStatus(status: FeedStatus, detail?: string): void;
  onHello(dataMode: DataMode): void;
  /** Called when the socket opens again after a drop, so the host can backfill the gap. */
  onReconnect?(): void;
  /** Upstream (server ⇄ provider) connection changes. */
  onUpstream?(status: string): void;
}

export interface Feed {
  subscribe(symbol: string): void;
  unsubscribe(symbol: string): void;
  /** Server-aligned clock (ms), estimated from ping round trips. */
  serverNow(): number;
  /** Test control: drop the connection and stay offline until reconnect(). */
  disconnect(): void;
  reconnect(): void;
  readonly connected: boolean;
  /** Messages received from the relay since start. */
  readonly messages: number;
  close(): void;
}

/** WebSocket client for the relay: reconnects with backoff and re-subscribes on reconnect. */
export function connectFeed(handlers: FeedHandlers): Feed {
  const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;
  const symbols = new Set<string>();
  let socket: WebSocket | null = null;
  let attempt = 0;
  let offset = 0;
  let closed = false;
  let pingTimer: number | undefined;
  let retryTimer: number | undefined;
  let everOpened = false;
  let suspended = false;
  let messages = 0;

  const send = (m: ClientMessage) => {
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(m));
  };

  const connect = () => {
    handlers.onStatus(attempt ? 'reconnecting' : 'connecting');
    const ws = new WebSocket(url);
    socket = ws;
    ws.onopen = () => {
      attempt = 0;
      handlers.onStatus('open');
      for (const s of symbols) send({ type: 'subscribe', symbol: s });
      send({ type: 'ping', t: Date.now() });
      pingTimer = window.setInterval(() => send({ type: 'ping', t: Date.now() }), 15_000);
      if (everOpened) handlers.onReconnect?.();
      everOpened = true;
    };
    ws.onmessage = (e: MessageEvent<string>) => {
      messages++;
      let m: ServerMessage;
      try {
        m = JSON.parse(e.data) as ServerMessage;
      } catch {
        return;
      }
      if (m.type === 'tick') handlers.onTick(m.tick);
      else if (m.type === 'hello') {
        offset = m.serverTime - Date.now();
        handlers.onHello(m.dataMode);
      } else if (m.type === 'pong' && m.t !== undefined) {
        const now = Date.now();
        offset = m.serverTime - (m.t + (now - m.t) / 2);
      } else if (m.type === 'error') handlers.onStatus('open', `${m.code}: ${m.message}`);
      else if (m.type === 'status') handlers.onUpstream?.(m.upstream);
    };
    ws.onclose = () => {
      window.clearInterval(pingTimer);
      socket = null;
      if (closed || suspended) return handlers.onStatus('closed', suspended ? 'Disconnected by the test control' : undefined);
      attempt++;
      handlers.onStatus('reconnecting');
      retryTimer = window.setTimeout(connect, Math.min(15_000, 500 * 2 ** attempt));
    };
  };
  connect();

  return {
    subscribe(symbol) {
      symbols.add(symbol);
      send({ type: 'subscribe', symbol });
    },
    unsubscribe(symbol) {
      symbols.delete(symbol);
      send({ type: 'unsubscribe', symbol });
    },
    serverNow: () => Date.now() + offset,
    disconnect() {
      suspended = true;
      window.clearTimeout(retryTimer);
      socket?.close(1000);
    },
    reconnect() {
      if (!suspended) return;
      suspended = false;
      attempt = 1; // counts as a reconnect: onReconnect → backfill
      if (!socket) connect();
    },
    get connected() {
      return socket?.readyState === WebSocket.OPEN;
    },
    get messages() {
      return messages;
    },
    close() {
      closed = true;
      window.clearInterval(pingTimer);
      window.clearTimeout(retryTimer);
      socket?.close(1000);
    },
  };
}
