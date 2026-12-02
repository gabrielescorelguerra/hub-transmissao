// Tela aberta no celular ao escanear o QR de "Arquivo": recebe direto do computador.
import { h, icon } from './ui.js';
import { startReceiver, fmtSize } from './p2p.js';

export async function mountReceber(root, id, ctx = {}) {
  ctx.brand = 'Receber arquivo';
  const title = h('h2', {}, 'Conectando ao computador…');
  const sub = h('p', { class: 'qr-note' }, 'Mantenha esta tela aberta.');
  const bar = h('div', { class: 'tx-bar' }, h('i', {}));
  const action = h('div', { class: 'qr-actions' });
  root.append(h('main', { class: 'l-main' }, h('section', { class: 'l-sec' }, h('div', { class: 'qr-body tx' }, icon('download', 28), title, sub, bar, action))));
  if (!id) { title.textContent = 'Link inválido'; bar.hidden = true; return () => {}; }
  let r = null, url = null;
  const fail = (m) => { title.textContent = 'Não foi possível receber'; sub.textContent = m; bar.hidden = true; };
  try {
    r = await startReceiver(id, {
      onMeta: (m) => { title.textContent = m.name; sub.textContent = `${fmtSize(m.size)} · recebendo…`; },
      onProgress: (p) => { bar.firstChild.style.width = (p * 100).toFixed(1) + '%'; },
      onDone: (blob, m) => {
        bar.firstChild.style.width = '100%'; sub.textContent = `${fmtSize(blob.size)} · pronto`;
        url = URL.createObjectURL(blob);
        action.replaceChildren(h('a', { class: 'btn primary', href: url, download: m?.name || 'arquivo' }, icon('download', 14), 'Salvar arquivo'));
      },
      onError: fail,
    });
  } catch (e) { fail(e.message); }
  return () => { r?.destroy(); if (url) URL.revokeObjectURL(url); };
}
