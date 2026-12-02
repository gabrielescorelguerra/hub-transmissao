// Página "Outros": ferramentas pequenas. Hoje: gerador de QR code (tudo roda no navegador, sem anúncios).
import qrcode from './vendor/qrcode.mjs';
import { h, icon, toast } from './ui.js';
import { CONFIG } from './config.js';
import * as S from './store.js';
import { startSender, fmtSize } from './p2p.js';

// a biblioteca usa Latin-1 por padrão; troca por UTF-8 (acentos e emojis)
qrcode.stringToBytes = (s) => Array.from(new TextEncoder().encode(s));

const TYPES = [
  ['link', 'Link / texto', 'link'], ['wifi', 'Wi‑Fi', 'wifi'], ['whats', 'WhatsApp', 'message'],
  ['tel', 'Telefone', 'phone'], ['email', 'E‑mail', 'mail'], ['file', 'Arquivo', 'upload'],
];
const esc = (s) => String(s).replace(/([\;,:"])/g, '\\$1');
const siteBase = () => location.origin + location.pathname.replace(/[^/]*$/, '');

function build(type, v) {
  switch (type) {
    case 'link': return (v.text || '').trim();
    case 'wifi': return v.ssid ? `WIFI:T:${v.sec};S:${esc(v.ssid)};P:${esc(v.pass || '')};${v.hidden ? 'H:true;' : ''};` : '';
    case 'whats': { const n = (v.num || '').replace(/\D/g, ''); return n ? `https://wa.me/${n}${v.msg ? '?text=' + encodeURIComponent(v.msg) : ''}` : ''; }
    case 'tel': return v.num ? 'tel:' + v.num.replace(/[^\d+]/g, '') : '';
    case 'email': return v.to ? `mailto:${v.to.trim()}${v.subj || v.body ? '?' + [v.subj && 'subject=' + encodeURIComponent(v.subj), v.body && 'body=' + encodeURIComponent(v.body)].filter(Boolean).join('&') : ''}` : '';
    case 'file': return v.url || '';
    default: return '';
  }
}

function makeQr(data, ecl) {
  const q = qrcode(0, ecl);
  q.addData(data); q.make();
  return q;
}
function svgOf(q, fg, bg, margin = 4) {
  const n = q.getModuleCount(), size = n + margin * 2;
  let d = '';
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) d += `M${c + margin} ${r + margin}h1v1h-1z`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges"><rect width="${size}" height="${size}" fill="${bg}"/><path d="${d}" fill="${fg}"/></svg>`;
}
function download(name, blob) {
  const a = h('a', { href: URL.createObjectURL(blob), download: name }); document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

export async function mountOutros(root, ctx = {}) {
  const m = await S.loadManifest().catch(() => ({}));
  ctx.brand = m.title || CONFIG.siteName;
  let sender = null;
  let type = 'link', ecl = 'M', fg = '#000000', bg = '#ffffff';
  const v = { sec: 'WPA' };
  let svg = '';

  const preview = h('div', { class: 'qr-box', 'aria-live': 'polite' });
  const info = h('p', { class: 'qr-info' });
  const dlSvg = h('button', { class: 'btn', onclick: () => download('qrcode.svg', new Blob([svg], { type: 'image/svg+xml' })) }, icon('download', 14), 'SVG');
  const dlPng = h('button', { class: 'btn primary', onclick: async () => {
    const img = new Image(); img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
    await img.decode().catch(() => {});
    const c = h('canvas', { width: 1024, height: 1024 }); const g = c.getContext('2d'); g.imageSmoothingEnabled = false; g.drawImage(img, 0, 0, 1024, 1024);
    c.toBlob((b) => b && download('qrcode.png', b), 'image/png');
  } }, icon('download', 14), 'Baixar PNG');
  const cpBtn = h('button', { class: 'btn', onclick: async () => {
    try { const img = new Image(); img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg); await img.decode(); const c = h('canvas', { width: 768, height: 768 }); c.getContext('2d').drawImage(img, 0, 0, 768, 768);
      const b = await new Promise((r) => c.toBlob(r, 'image/png')); await navigator.clipboard.write([new ClipboardItem({ 'image/png': b })]); toast('Imagem copiada', { type: 'ok', ms: 1600 }); }
    catch { toast('Seu navegador não permite copiar a imagem. Use Baixar PNG.', { type: 'error' }); }
  } }, icon('copy', 14), 'Copiar');
  const actions = h('div', { class: 'qr-actions' }, dlPng, dlSvg, cpBtn);

  function render() {
    const data = build(type, v);
    svg = '';
    if (!data) { preview.className = 'qr-box empty'; preview.replaceChildren(h('span', {}, 'Preencha os campos para ver o QR')); info.textContent = ''; actions.hidden = true; return; }
    try {
      const q = makeQr(data, ecl);
      svg = svgOf(q, fg, bg);
      preview.className = 'qr-box'; preview.innerHTML = svg;
      info.textContent = `${data.length > 90 ? data.slice(0, 90) + '…' : data}`;
      actions.hidden = false;
    } catch {
      preview.className = 'qr-box empty'; preview.replaceChildren(h('span', {}, 'Conteúdo grande demais para um QR. Use link ou arquivo.')); info.textContent = ''; actions.hidden = true;
    }
  }

  const field = (label, el) => h('label', { class: 'qr-field' }, h('span', {}, label), el);
  const inp = (key, ph, extra = {}) => h('input', { class: 'input', placeholder: ph, value: v[key] || '', oninput: (e) => { v[key] = e.target.value; render(); }, ...extra });
  const area = (key, ph, rows = 4) => h('textarea', { class: 'input', rows, placeholder: ph, oninput: (e) => { v[key] = e.target.value; render(); } }, v[key] || '');

  const form = h('div', { class: 'qr-form' });
  function drawForm() {
    form.replaceChildren();
    if (type === 'link') form.append(field('Link ou texto', area('text', 'https://… ou qualquer texto')));
    if (type === 'wifi') form.append(field('Nome da rede', inp('ssid', 'Nome do Wi‑Fi', { autocomplete: 'off' })), field('Senha', inp('pass', 'Senha', { autocomplete: 'off' })),
      field('Segurança', h('select', { class: 'select', onchange: (e) => { v.sec = e.target.value; render(); } }, ...[['WPA', 'WPA/WPA2/WPA3'], ['WEP', 'WEP'], ['nopass', 'Sem senha']].map(([k, l]) => h('option', { value: k, selected: v.sec === k }, l)))),
      h('label', { class: 'qr-check' }, h('input', { type: 'checkbox', checked: !!v.hidden, onchange: (e) => { v.hidden = e.target.checked; render(); } }), 'Rede oculta'));
    if (type === 'whats') form.append(field('Número (com DDD)', inp('num', '5511999999999', { inputmode: 'tel' })), field('Mensagem (opcional)', area('msg', 'Olá!', 3)));
    if (type === 'tel') form.append(field('Telefone', inp('num', '+55 11 99999-9999', { inputmode: 'tel' })));
    if (type === 'email') form.append(field('Para', inp('to', 'nome@exemplo.com', { type: 'email' })), field('Assunto (opcional)', inp('subj', '')), field('Mensagem (opcional)', area('body', '', 3)));
    if (type === 'file') drawFile();
    render();
  }

  function drawFile() {
    const st = h('p', { class: 'qr-note' });
    const bar = h('div', { class: 'tx-bar', hidden: true }, h('i', {}));
    const pick = h('input', { type: 'file', hidden: true, onchange: (e) => start(e.target.files[0]) });
    const drop = h('button', { class: 'qr-drop', type: 'button', onclick: () => pick.click() }, icon('upload', 22), h('b', {}, v.fileName || 'Escolher arquivo'), h('span', {}, v.fileName ? `${fmtSize(v.fileSize)} · clique para trocar` : 'Vai direto para o celular, sem enviar para nenhum servidor'));
    async function start(f) {
      if (!f) return;
      sender?.destroy(); sender = null; v.url = ''; v.fileName = f.name; v.fileSize = f.size; drawFile();
      const st2 = form.querySelector('.qr-note'), bar2 = form.querySelector('.tx-bar'); st2.textContent = 'Preparando…';
      try {
        sender = await startSender(f, {
          onId: (id) => { v.url = siteBase() + '#/receber/' + id; st2.textContent = 'Escaneie com o celular. Mantenha esta página aberta até terminar.'; render(); },
          onState: (s) => { if (s === 'sending') { bar2.hidden = false; st2.textContent = 'Enviando…'; } if (s === 'done') st2.textContent = 'Enviado! Pode escanear de novo para outro aparelho.'; },
          onProgress: (p) => { bar2.firstChild.style.width = (p * 100).toFixed(1) + '%'; },
          onError: (m) => { st2.textContent = m; },
        });
      } catch (e) { st2.textContent = e.message || 'Falha ao iniciar'; }
    }
    form.replaceChildren(drop, pick, st, bar, h('p', { class: 'qr-note' }, 'O arquivo vai direto deste aparelho para o celular. Esta página precisa continuar aberta durante a transferência.'));
    render();
  }

  const tabs = h('div', { class: 'seg qr-tabs', role: 'tablist' }, ...TYPES.map(([k, label, ic]) => h('button', { type: 'button', role: 'tab', dataset: { k }, class: k === type ? 'on' : '', onclick: () => {
    type = k; tabs.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.k === k)); drawForm();
  } }, icon(ic, 14), label)));

  const colorIn = (get, set, label) => h('label', { class: 'qr-color' }, h('input', { type: 'color', value: get(), oninput: (e) => { set(e.target.value); render(); } }), label);
  const opts = h('div', { class: 'qr-opts' }, colorIn(() => fg, (c) => { fg = c; }, 'Cor'), colorIn(() => bg, (c) => { bg = c; }, 'Fundo'),
    h('label', { class: 'qr-color' }, 'Correção', h('select', { class: 'select', style: { width: 'auto', height: '30px' }, onchange: (e) => { ecl = e.target.value; render(); } }, ...[['L', 'Baixa'], ['M', 'Média'], ['Q', 'Alta'], ['H', 'Máxima']].map(([k, l]) => h('option', { value: k, selected: k === ecl }, l)))));

  const main = h('main', { class: 'l-main' },
    h('header', { class: 'l-intro' }, h('h1', {}, 'Outros'), h('p', {}, 'Ferramentas rápidas para o dia a dia.')),
    h('section', { class: 'l-sec' },
      h('header', {}, h('span', { class: 'ic' }, icon('qr', 19)), h('span', { class: 'sec-title' }, 'Gerador de QR code')),
      h('div', { class: 'qr-body' }, tabs, h('div', { class: 'qr-grid' }, h('div', {}, form, opts), h('div', { class: 'qr-out' }, preview, info, actions)))));
  root.append(main);
  drawForm();
  return () => { sender?.destroy(); };
}
