// Transferência de arquivo direta entre dois aparelhos (WebRTC via PeerJS). O arquivo não passa por servidor:
// o serviço público do PeerJS só ajuda os dois a se encontrarem.
let loading = null;
export function loadPeer() {
  if (window.peerjs?.Peer) return Promise.resolve(window.peerjs.Peer);
  loading ||= new Promise((ok, fail) => {
    const s = document.createElement('script'); s.src = new URL('./vendor/peerjs.min.js', import.meta.url).href;
    s.onload = () => (window.peerjs?.Peer ? ok(window.peerjs.Peer) : fail(new Error('Falha ao carregar o módulo de transferência')));
    s.onerror = () => fail(new Error('Falha ao carregar o módulo de transferência')); document.head.append(s);
  });
  return loading;
}
const CHUNK = 64 * 1024;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
export const fmtSize = (n) => n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(0) + ' KB' : (n / 1048576).toFixed(1) + ' MB';

/** Lado de quem envia (PC). Devolve { id, destroy }. */
export async function startSender(file, { onId, onState, onProgress, onError }) {
  const Peer = await loadPeer();
  const peer = new Peer(undefined, window.__peerOpts);
  peer.on('error', (e) => onError?.(e.type === 'network' || e.type === 'server-error' || e.type === 'socket-error' ? 'Sem conexão com o serviço de encontro. Verifique a internet.' : (e.message || String(e))));
  peer.on('open', (id) => onId(id));
  peer.on('connection', (conn) => {
    conn.on('open', async () => {
      try {
        onState?.('sending', conn);
        conn.send({ t: 'meta', name: file.name, size: file.size, type: file.type });
        let off = 0;
        while (off < file.size) {
          const buf = await file.slice(off, off + CHUNK).arrayBuffer();
          while (conn.dataChannel && conn.dataChannel.bufferedAmount > 1048576) await wait(30);
          conn.send(buf); off += buf.byteLength; onProgress?.(off / file.size);
        }
        conn.send({ t: 'end' });
        while (conn.dataChannel && conn.dataChannel.bufferedAmount > 0) await wait(50);
        onState?.('done', conn);
      } catch (e) { onError?.(e.message || String(e)); }
    });
    conn.on('close', () => onState?.('closed', conn));
  });
  return { destroy: () => peer.destroy() };
}

/** Lado de quem recebe (celular). */
export async function startReceiver(id, { onMeta, onProgress, onDone, onError }) {
  const Peer = await loadPeer();
  const peer = new Peer(undefined, window.__peerOpts);
  let meta = null, parts = [], got = 0, finished = false;
  const timer = setTimeout(() => !meta && onError?.('Não consegui conectar. Confira se a página no computador continua aberta.'), 20000);
  peer.on('error', (e) => onError?.(e.type === 'peer-unavailable' ? 'Transferência não encontrada. A página no computador foi fechada ou o QR expirou.' : (e.message || String(e))));
  peer.on('open', () => {
    const conn = peer.connect(id, { reliable: true });
    conn.on('data', (d) => {
      if (d && d.t === 'meta') { meta = d; clearTimeout(timer); onMeta(d); return; }
      if (d && d.t === 'end') { finished = true; onDone(new Blob(parts, { type: meta?.type || 'application/octet-stream' }), meta); return; }
      parts.push(d); got += d.byteLength ?? d.size ?? 0; if (meta) onProgress?.(Math.min(1, got / (meta.size || 1)));
    });
    conn.on('close', () => { if (!finished) onError?.('A conexão foi interrompida antes de terminar.'); });
  });
  return { destroy: () => { clearTimeout(timer); peer.destroy(); } };
}
