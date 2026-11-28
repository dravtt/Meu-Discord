import { create } from 'zustand';
import { socket } from './socket';

/** Round trip time to the server (ms), newest last. null = the request failed. */
export const usePing = create<{ samples: (number | null)[] }>(() => ({ samples: [] }));
export const MAX = 40;

/** Measures the round trip to the server every 2 s while a call is open. Returns a stop function. */
export function startPing() {
  let stopped = false;
  usePing.setState({ samples: [] });
  async function once() {
    const t0 = performance.now();
    let ms: number | null = null;
    try {
      // Over the already open chat connection: no new handshake, so it is the real round trip.
      await new Promise<void>((resolve, reject) => {
        if (!socket?.connected) return reject(new Error('offline'));
        socket.timeout(3000).emit('latency', (err: unknown) => (err ? reject(err) : resolve()));
      });
      ms = Math.round(performance.now() - t0);
    } catch { /* offline or no answer */ }
    if (!stopped) usePing.setState((s) => ({ samples: [...s.samples, ms].slice(-MAX) }));
  }
  void once();
  const id = setInterval(() => void once(), 2000);
  return () => { stopped = true; clearInterval(id); };
}
