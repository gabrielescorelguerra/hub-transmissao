// Ferramentas de IA do editor. A IA só propõe; nada é gravado sem o usuário aceitar.
import { h, icon, modal, toast, menu } from '../ui.js';
import * as AI from '../ai.js';
import * as S from '../store.js';
import * as Tree from '../tree.js';
import { parseBlocks, blocksToMd, blockSource, sourceToBlocks, renderMarkdown } from '../md.js';
import { diffLines } from '../diff.js';

const SYSTEM = 'Você é um assistente de redação de documentação técnica em português do Brasil, para uma equipe que opera transmissões ao vivo (câmeras, áudio, internet, plataformas de streaming). Escreva de forma clara, direta e objetiva, no mesmo tom do texto existente. Nunca invente nomes de menus, botões, versões ou números de que você não tenha certeza: nesses casos escreva [confirmar]. Responda somente com o que foi pedido, sem explicações nem introdução.';

export const todayIso = () => new Date().toISOString().slice(0, 10);
export const monthsSince = (iso) => { const d = new Date(iso + 'T12:00:00'); if (isNaN(d)) return null; return (Date.now() - d) / (30.44 * 864e5); };
export const fmtDate = (iso) => (/^\d{4}-\d{2}-\d{2}$/.test(iso || '') ? iso.split('-').reverse().join('/') : iso || '');

const ACTIONS = [
  ['fix', 'Corrigir ortografia e gramática', 'Corrija ortografia, gramática e pontuação. Não mude o sentido, o estilo nem a formatação.'],
  ['improve', 'Melhorar a escrita', 'Reescreva para ficar mais claro e bem escrito, mantendo todas as informações e a formatação markdown.'],
  ['short', 'Deixar mais curto', 'Reescreva de forma mais curta e direta, sem perder informação importante.'],
  ['simple', 'Simplificar a linguagem', 'Reescreva com palavras simples, para alguém sem experiência técnica entender.'],
  ['steps', 'Transformar em passo a passo', 'Reescreva como uma lista numerada (markdown "1. ") de passos curtos, começando cada um por um verbo.'],
  ['continue', 'Continuar escrevendo', 'Escreva a continuação natural deste texto (1 a 3 parágrafos curtos ou itens). Devolva SOMENTE a continuação, sem repetir o texto original.'],
  ['free', 'Instrução livre…', null],
];

export function createAiTools(ed) {
  const siteLabels = () => Tree.pages(S.manifest()).map((p) => p.label).slice(0, 80);
  const pageCtx = (idx) => {
    const before = idx > 0 ? blocksToMd(ed.doc.blocks.slice(0, idx)).slice(-1800) : '';
    return `Título da página: ${ed.doc?.fm.title || ''}\nOutras páginas do site: ${siteLabels().join('; ')}\n${before ? `Texto anterior na página:\n"""\n${before}\n"""` : ''}`;
  };

  /** Mostra "aguarde" com cancelar enquanto `fn(signal)` roda. Devolve o resultado ou null. */
  async function working(title, fn) {
    const ac = new AbortController(); let finished = false;
    const m = modal({ title, width: 340, body: h('div', { class: 'ai-busy' }, h('span', { class: 'ai-spin' }), 'Aguarde…'), onClose: () => { if (!finished) ac.abort(); },
      footer: [h('button', { class: 'btn', onclick: () => m.close() }, 'Cancelar')] });
    try { return await fn(ac.signal); }
    catch (e) { if (e.name !== 'AbortError') toast(e.message || 'Falha na IA', { type: 'error', ms: 6000 }); return null; }
    finally { finished = true; m.close(); }
  }

  /** Proposta editável com diff. Resolve com o markdown final ou null. */
  function review({ title, original, proposal, retry, accept = 'Aceitar', sources = [] }) {
    return new Promise((resolve) => {
      let done = false; const finish = (v) => { if (done) return; done = true; m.close(); resolve(v); };
      const ta = h('textarea', { class: 'input ai-ta', rows: 9, 'aria-label': 'Proposta da IA (você pode editar)', oninput: paint });
      const diffBox = h('div', { class: 'ai-diff' });
      const src = h('div', { class: 'ai-src' });
      function paint() {
        const { rows } = diffLines(original, ta.value);
        diffBox.replaceChildren(...rows.map((r) => h('div', { class: 'ai-row ' + (r.t === '+' ? 'add' : r.t === '-' ? 'del' : '') }, h('span', {}, r.t === ' ' ? '' : r.t), r.x || ' ')));
        diffBox.hidden = !original;
      }
      const setSources = (list) => { src.replaceChildren(...(list.length ? [h('b', {}, 'Fontes consultadas: '), ...list.slice(0, 6).map((s) => h('a', { href: s.url, target: '_blank', rel: 'noopener noreferrer' }, s.title.slice(0, 50)))] : [])); };
      ta.value = proposal; paint(); setSources(sources);
      const again = h('button', { class: 'btn', onclick: async () => { again.disabled = true; const r = await retry(); again.disabled = false; if (r) { ta.value = r.proposal; paint(); setSources(r.sources || []); } } }, icon('shuffle', 14), 'Gerar outra');
      const m = modal({ title, width: 640, onClose: () => { if (!done) { done = true; resolve(null); } },
        body: h('div', { class: 'qr-form' }, h('p', { class: 'qr-note' }, 'Confira antes de aceitar. Você pode editar o texto abaixo.'), ta, original ? h('div', {}, h('div', { class: 'ai-lbl' }, 'O que muda'), diffBox) : null, src),
        footer: [again, h('span', { class: 'grow' }), h('button', { class: 'btn', onclick: () => finish(null) }, 'Descartar'), h('button', { class: 'btn primary', onclick: () => finish(ta.value.trim()) }, icon('check', 14), accept)] });
    });
  }

  // ───────── ações em um bloco ─────────
  async function blockAction(b, key) {
    const api = ed.visualApi; const act = ACTIONS.find((a) => a[0] === key); if (!api || !act) return;
    if (!await AI.ensureConfigured()) return;
    const original = blockSource(b).trim();
    if (!original && key !== 'free') { toast('Escreva algo no bloco primeiro.'); return; }
    let instr = act[2];
    if (key === 'free') {
      const { ask } = await import('../ui.js');
      instr = await ask({ title: 'Instrução para a IA', input: true, placeholder: 'Ex.: explique para um iniciante', confirm: 'Gerar' }); if (!instr) return;
    }
    const idx = ed.doc.blocks.indexOf(b);
    const gen = async () => {
      const r = await working('Gerando…', (signal) => AI.complete({ system: SYSTEM, signal, maxTokens: 1500,
        prompt: `${pageCtx(idx)}\n\nTexto a trabalhar (markdown):\n"""\n${original}\n"""\n\nTarefa: ${instr}\nResponda somente com o markdown resultante, preservando o formato (listas, negrito, código).` }));
      if (!r) return null;
      const out = AI.cleanMd(r.text);
      return { proposal: key === 'continue' ? `${original}\n\n${out}`.trim() : out, sources: r.sources };
    };
    const first = await gen(); if (!first) return;
    const final = await review({ title: act[1], original, proposal: first.proposal, retry: gen });
    if (final) api.replaceBlock(b, sourceToBlocks(final));
  }

  function blockMenu(anchor, b) {
    menu(anchor, [...ACTIONS.map(([k, label]) => ({ label, icon: k === 'free' ? 'pen' : 'sparkles', onClick: () => blockAction(b, k) })), { sep: true }, { label: 'Configurar IA', icon: 'settings', onClick: () => AI.openAiSettings() }]);
  }

  // ───────── gerar a partir de tópicos ─────────
  async function generate() {
    if (!ed.doc) { toast('Abra uma página primeiro.'); return; }
    if (!await AI.ensureConfigured()) return;
    const ta = h('textarea', { class: 'input', rows: 7, placeholder: 'Ex.: Como iniciar a transmissão no YouTube pelo OBS. Tópicos: conferir câmera, abrir OBS, colar chave, iniciar.' });
    const go = await new Promise((res) => { const m = modal({ title: 'Escrever com IA', sub: 'Descreva o assunto ou liste tópicos. A IA escreve; você revisa.', width: 560, onClose: () => res(false),
      body: ta, footer: [h('button', { class: 'btn', onclick: () => m.close() }, 'Cancelar'), h('button', { class: 'btn primary', onclick: () => { if (!ta.value.trim()) return; res(true); m.close(); } }, icon('sparkles', 14), 'Gerar')] }); });
    const topics = ta.value.trim(); if (!go || !topics) return;
    const api = ed.visualApi; const at = api?.selected(); const idx = at ? ed.doc.blocks.indexOf(at) + 1 : ed.doc.blocks.length;
    const gen = async () => {
      const r = await working('Escrevendo…', (signal) => AI.complete({ system: SYSTEM, signal, maxTokens: 3000, temperature: 0.5,
        prompt: `${pageCtx(idx)}\n\nEscreva o conteúdo em markdown para esta página/trecho, com base no pedido abaixo. Use títulos (##), listas numeradas para procedimentos e, quando fizer sentido, avisos no formato ":::tip" / ":::warning" fechados com ":::". Não repita o título da página.\n\nPedido:\n"""\n${topics}\n"""` }));
      return r ? { proposal: AI.cleanMd(r.text), sources: r.sources } : null;
    };
    const first = await gen(); if (!first) return;
    const final = await review({ title: 'Texto gerado', original: '', proposal: first.proposal, retry: gen, accept: 'Inserir na página' });
    if (final) api.insertAfter(at, sourceToBlocks(final));
  }

  // ───────── revisão da página ─────────
  function localChecks() {
    const out = []; const md = ed.docMd(); const fm = ed.doc.fm;
    const pages = new Set([...ed.pagePaths(), ...Tree.allPaths(S.manifest())]); const files = new Set(S.allFilePaths());
    if (!fm.description) out.push({ tipo: 'local', problema: 'A página não tem descrição (SEO). Preencha em Propriedades → SEO.' });
    ed.doc.blocks.forEach((b) => { if (b.type === 'image' && !b.alt) out.push({ tipo: 'local', problema: `Imagem sem texto alternativo: ${b.src || ''}`, trecho: '' }); });
    for (const m of md.matchAll(/(?<!!)\[[^\]]*\]\(([^)\s]+)/g)) {
      const href = m[1]; if (/^(https?:|mailto:|tel:|data:)/i.test(href) || /^#[^/]/.test(href)) continue;
      const p = href.replace(/^#\/docs\//, '').replace(/^\.?\//, '').replace(/[#?].*$/, '').replace(/\.md$/, '');
      const isPage = href.startsWith('#/docs/') || /\.md($|#)/.test(href) || !/\.[a-z0-9]{2,5}$/i.test(p);
      if (isPage ? !pages.has(p) : !files.has(p)) out.push({ tipo: 'local', problema: `Link interno quebrado: ${href}`, trecho: m[0].replace(/^\[/, '') });
    }
    let last = 1; const seen = new Set();
    for (const b of ed.doc.blocks) {
      const lv = /^h([1-4])$/.exec(b.type)?.[1]; if (!lv) continue;
      if (!b.text?.trim()) out.push({ tipo: 'local', problema: 'Título vazio.' });
      if (+lv > last + 1) out.push({ tipo: 'local', problema: `Título pulou de nível (de ${last} para ${lv}): "${b.text}"` });
      last = +lv; const k = (b.text || '').trim().toLowerCase(); if (k && seen.has(k)) out.push({ tipo: 'local', problema: `Título repetido: "${b.text}"` }); seen.add(k);
    }
    const c = AI.cfg();
    if (!fm.verified) out.push({ tipo: 'local', problema: 'Esta página nunca foi marcada como verificada.' });
    else { const mo = monthsSince(fm.verified); if (mo !== null && mo > c.staleMonths) out.push({ tipo: 'local', problema: `Última verificação há ${Math.floor(mo)} meses (${fmtDate(fm.verified)}).` }); }
    return out;
  }

  function applyFix(trecho, sug) {
    ed.flush(); const md = ed.docMd(); const i = md.indexOf(trecho); if (!trecho || i < 0) return false;
    ed.doc.blocks = parseBlocks(md.slice(0, i) + sug + md.slice(i + trecho.length)); ed.touch(); ed.visual.refresh(); return true;
  }

  async function reviewPage() {
    if (!ed.doc) { toast('Abra uma página primeiro.'); return; }
    ed.flush();
    const local = localChecks(); const c = AI.cfg();
    const keyOk = AI.isConfigured();
    const searchCb = h('input', { type: 'checkbox', checked: !!c.search });
    const ref = h('textarea', { class: 'input', rows: 4, placeholder: 'Opcional: cole aqui o trecho da documentação oficial para a IA comparar com a página.' });
    const go = await new Promise((res) => { const m = modal({ title: 'Revisar página', sub: ed.doc.fm.title || '', width: 560, onClose: () => res(null),
      body: h('div', { class: 'qr-form' },
        h('p', { class: 'qr-note' }, 'A revisão checa erros de português, passos confusos, termos inconsistentes e informação possivelmente ultrapassada. Links e imagens são conferidos sem IA.'),
        h('label', { class: 'qr-check ai-opt' }, searchCb, h('span', {}, `Pesquisar na web (${AI.PROVIDERS[c.provider].search})`, h('small', {}, 'Melhor para achar o que ficou ultrapassado. Mais lento e mais caro.'))),
        h('label', { class: 'qr-field' }, h('span', {}, 'Texto de referência'), ref)),
      footer: [h('button', { class: 'btn', onclick: () => { res('local'); m.close(); } }, 'Só verificações locais'), h('span', { class: 'grow' }), h('button', { class: 'btn primary', onclick: async () => { res('ai'); m.close(); } }, icon('sparkles', 14), 'Revisar com IA')] }); });
    if (!go) return;
    let findings = [], sources = [];
    if (go === 'ai') {
      if (!keyOk && !await AI.ensureConfigured()) return;
      const search = searchCb.checked; AI.saveCfg({ search });
      const r = await working('Revisando a página…', (signal) => AI.complete({ system: SYSTEM, signal, search, maxTokens: 4000, temperature: 0.2,
        prompt: `Hoje é ${todayIso()}. Revise a página de documentação abaixo.\nTítulo: ${ed.doc.fm.title || ''}\nOutras páginas do site (para checar consistência de termos): ${siteLabels().join('; ')}\n${ref.value.trim() ? `\nTEXTO DE REFERÊNCIA (fonte oficial colada pelo autor; confronte a página com ele):\n"""\n${ref.value.trim().slice(0, 12000)}\n"""\n` : ''}\n${search ? 'Use a pesquisa na web para conferir o que muda com o tempo (versões, menus, nomes de botões, preços, procedimentos de plataformas) e informe a fonte.' : 'Você NÃO tem acesso à web: para fatos que mudam com o tempo, use precisa_verificar=true em vez de afirmar que está errado.'}\n\nPÁGINA (markdown):\n"""\n${ed.docMd().slice(0, 24000)}\n"""\n\nProcure: erros de português; passos fora de ordem, faltando ou ambíguos; termos inconsistentes; frases confusas; informação provavelmente ultrapassada ou incorreta.\nResponda SOMENTE com um array JSON (no máximo 15 itens, os mais importantes primeiro). Cada item:\n{"tipo":"erro|clareza|ordem|faltando|inconsistencia|desatualizado","trecho":"cópia EXATA e curta (até 200 caracteres) do texto da página, ou \\"\\" se for geral","problema":"explicação curta","sugestao":"texto que substituiria o trecho, ou \\"\\" se não houver substituição direta","precisa_verificar":true,"fonte":"URL se houver"}\nSe não houver problemas, responda [].` }));
      if (!r) return;
      try { const j = AI.parseJson(r.text); findings = (Array.isArray(j) ? j : []).filter((x) => x && x.problema); } catch (e) { toast(e.message, { type: 'error' }); return; }
      sources = r.sources || [];
    }
    showFindings(local, findings, sources, go === 'ai');
  }

  function showFindings(local, ai, sources, ranAi) {
    const TIPO = { erro: 'Erro', clareza: 'Clareza', ordem: 'Ordem', faltando: 'Faltando', inconsistencia: 'Inconsistência', desatualizado: 'Possivelmente ultrapassado', local: 'Verificação' };
    const card = (f) => {
      const el = h('div', { class: `ai-find ${f.tipo}` });
      const found = !!f.trecho && !!f.sugestao && ed.docMd().includes(f.trecho);
      el.append(...[h('div', { class: 'ai-find-h' }, h('span', { class: 'ai-chip' }, TIPO[f.tipo] || f.tipo), f.precisa_verificar ? h('span', { class: 'ai-chip warn' }, 'confirmar') : null),
        h('p', {}, f.problema),
        f.trecho ? h('blockquote', {}, f.trecho) : null,
        f.sugestao ? h('div', { class: 'ai-sug' }, h('b', {}, 'Sugestão: '), f.sugestao) : null,
        f.fonte && /^https?:/.test(f.fonte) ? h('a', { href: f.fonte, target: '_blank', rel: 'noopener noreferrer', class: 'small' }, 'Fonte') : null].filter(Boolean));
      const acts = h('div', { class: 'ai-find-a' });
      if (f.sugestao) {
        acts.append(h('button', { class: 'btn sm primary', disabled: !found, title: found ? '' : 'Trecho não localizado na página', onclick: (e) => { if (applyFix(f.trecho, f.sugestao)) { el.classList.add('done'); e.currentTarget.replaceChildren(icon('check', 13), 'Aplicado'); e.currentTarget.disabled = true; } else toast('Trecho não encontrado; a página mudou.', { type: 'error' }); } }, 'Aplicar'));
        acts.append(h('button', { class: 'btn sm', onclick: () => navigator.clipboard?.writeText(f.sugestao).then(() => toast('Sugestão copiada', { ms: 1400 })) }, 'Copiar'));
      }
      acts.append(h('button', { class: 'btn sm ghost', onclick: () => el.remove() }, 'Ignorar'));
      el.append(acts); return el;
    };
    const list = h('div', { class: 'ai-finds' }, ...ai.map(card), ...local.map(card));
    if (!ai.length && !local.length) list.append(h('p', { class: 'muted' }, 'Nenhum problema encontrado.'));
    const m = modal({ title: 'Resultado da revisão', sub: ranAi ? `${ai.length} sugestão(ões) da IA · ${local.length} verificação(ões) locais` : `${local.length} verificação(ões) locais`, width: 640,
      body: h('div', {}, list, sources.length ? h('div', { class: 'ai-src' }, h('b', {}, 'Fontes consultadas: '), ...sources.slice(0, 8).map((s) => h('a', { href: s.url, target: '_blank', rel: 'noopener noreferrer' }, s.title.slice(0, 50)))) : null,
        ranAi ? h('p', { class: 'qr-note' }, 'A IA pode errar. Confirme itens marcados "confirmar" antes de aplicar.') : null),
      footer: [ed.doc.fm.verified !== todayIso() ? h('button', { class: 'btn', onclick: () => { ed.updateMeta(ed.node(), { verified: todayIso() }); ed.panel.render(); toast('Página marcada como verificada hoje', { type: 'ok', ms: 1800 }); } }, icon('check', 14), 'Marcar como verificada hoje') : null, h('span', { class: 'grow' }), h('button', { class: 'btn primary', onclick: () => m.close() }, 'Fechar')] });
  }

  // ───────── páginas para revisar (sem IA) ─────────
  async function staleList() {
    const pages = Tree.pages(S.manifest()); const c = AI.cfg();
    const body = h('div', { class: 'ai-stale' }, h('p', { class: 'muted' }, 'Carregando páginas…'));
    const m = modal({ title: 'Páginas para revisar', sub: `Sem verificação há mais de ${c.staleMonths} meses (ajuste em Configurar IA).`, width: 620, body, footer: [h('span', { class: 'grow' }), h('button', { class: 'btn primary', onclick: () => m.close() }, 'Fechar')] });
    const rows = (await Promise.all(pages.map(async (n) => { try { const p = await S.loadPage(n.path); return { n, v: p?.fm?.verified || '' }; } catch { return { n, v: '' }; } })))
      .map((r) => ({ ...r, mo: r.v ? monthsSince(r.v) : Infinity })).filter((r) => r.mo === null ? false : r.mo > c.staleMonths).sort((a, b) => b.mo - a.mo);
    const draw = () => {
      body.replaceChildren(...(rows.length ? rows.map((r) => {
        const row = h('div', { class: 'ai-stale-row' }, icon(r.n.icon || 'file-text', 16, Tree.colorOf(S.manifest(), r.n.id) || 'currentColor'),
          h('button', { class: 'ai-link grow', onclick: () => { m.close(); ed.select(r.n.id); } }, r.n.label, h('small', {}, r.v ? `verificada em ${fmtDate(r.v)} (${Math.floor(r.mo)} meses)` : 'nunca verificada')),
          h('button', { class: 'btn sm', onclick: async () => { await S.patchPageFm(r.n.path, { verified: todayIso() }); if (ed.doc?.path === r.n.path) await ed.reloadDoc(); row.remove(); toast('Marcada como verificada', { ms: 1400 }); } }, 'Verificada hoje'));
        return row;
      }) : [h('p', { class: 'muted' }, 'Tudo em dia. Nenhuma página passou do prazo.')]));
    };
    draw();
  }

  // ───────── autocomplete ─────────
  // Barato de propósito: contexto curto (sem lista de páginas), poucos tokens de saída, modelo opcional mais barato,
  // modo manual (Ctrl+Espaço), pausa maior e limite diário.
  function attachComplete(pageEl) {
    let ghost = null, ac = null, timer = null, skip = false, lastAsked = '', capWarned = false;
    const clear = () => { clearTimeout(timer); ac?.abort(); ac = null; ghost?.remove(); ghost = null; };
    async function request(ta, manual = false) {
      const v = ta.value; const c = AI.cfg();
      if (document.activeElement !== ta || ta.selectionStart !== v.length || v.trim().length < (manual ? 3 : 20) || v.startsWith('/') || v.length > 2500) return;
      if (!manual && v === lastAsked) return;                       // não repete o mesmo pedido (ex.: depois do Esc)
      if (AI.acUsed() >= c.acDaily) { if (!capWarned) { capWarned = true; toast(`Limite diário do autocomplete atingido (${c.acDaily}). Ajuste em IA → Configurar IA.`, { ms: 5000 }); } return; }
      lastAsked = v; AI.acBump();
      const idx = +(ta.closest('.blk')?.dataset.i ?? ed.doc.blocks.length);
      const before = idx > 0 ? blocksToMd(ed.doc.blocks.slice(Math.max(0, idx - 2), idx)).slice(-450) : '';
      ac = new AbortController(); const mine = ac;
      let r; try { r = await AI.complete({ system: 'Continue o texto em português do Brasil (documentação de transmissão ao vivo). Responda só com a continuação curta (até 2 frases), sem repetir o texto e sem aspas.', signal: mine.signal, maxTokens: 60, temperature: 0.3, model: c.acModel || undefined,
        prompt: `${before ? `Antes:\n${before}\n\n` : ''}Continue de onde parou:\n${v.slice(-700)}` }); } catch { return; }
      if (mine !== ac || ta.value !== v || document.activeElement !== ta) return;
      let s = r.text.replace(/^["“]|["”]$/g, ''); if (s.startsWith(v.trim())) s = s.slice(v.trim().length);
      if (!s.trim()) return;
      if (!/\s$/.test(v) && !/^[\s,.;:!?)\]]/.test(s) && !s.startsWith('\n')) s = ' ' + s;
      const rect = ta.getBoundingClientRect();
      ghost = h('div', { class: 'ai-ghost', role: 'status', style: { left: Math.max(8, rect.left) + 'px', top: Math.min(rect.bottom + 4, innerHeight - 70) + 'px', maxWidth: Math.min(560, rect.width) + 'px' }, onmousedown: (e) => { e.preventDefault(); accept(); } },
        h('kbd', {}, 'Tab'), h('span', {}, s.replace(/\n/g, ' ↵ ')), h('small', {}, 'Esc ignora'));
      ghost._s = s; document.body.append(ghost);
    }
    function accept() {
      const ta = document.activeElement; if (!ghost || !ta?.matches?.('textarea.mdsrc')) { clear(); return; }
      const s = ghost._s; clear(); skip = true; ta.setRangeText(s, ta.value.length, ta.value.length, 'end'); ta.dispatchEvent(new Event('input', { bubbles: true })); ta.focus();
    }
    pageEl.addEventListener('input', (e) => {
      const ta = e.target; clear(); if (skip) { skip = false; return; }
      if (!ta.matches?.('textarea.mdsrc')) return;
      const c = AI.cfg(); if (c.acMode !== 'auto' || !AI.isConfigured()) return;
      timer = setTimeout(() => request(ta), 1500);
    });
    pageEl.addEventListener('keydown', (e) => {
      const ta = e.target;
      if (e.ctrlKey && e.code === 'Space' && ta.matches?.('textarea.mdsrc') && AI.cfg().acMode !== 'off' && AI.isConfigured()) { e.preventDefault(); e.stopPropagation(); clear(); request(ta, true); return; }
      if (!ghost) return;
      if (e.key === 'Tab' && !e.shiftKey) { e.preventDefault(); e.stopPropagation(); accept(); }
      else if (e.key === 'Escape') { e.stopPropagation(); clear(); }
      else if (!['Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) clear();
    }, true);
    pageEl.addEventListener('focusout', clear);
  }

  function mainMenu(anchor) {
    menu(anchor, [
      { label: 'Revisar esta página', icon: 'check', onClick: reviewPage },
      { label: 'Escrever com IA…', icon: 'sparkles', onClick: generate },
      { label: 'Páginas para revisar', icon: 'clock', onClick: staleList },
      { sep: true },
      { label: 'Configurar IA', icon: 'settings', onClick: () => AI.openAiSettings() },
    ], { align: 'right' });
  }

  return { mainMenu, blockMenu, attachComplete, reviewPage, generate, staleList };
}
