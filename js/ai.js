// Camada de IA: Gemini ou OpenRouter, chamados direto do navegador com a chave do próprio usuário.
// A chave fica só no localStorage deste aparelho (nunca vai para o repositório).
import { h, icon, modal, toast } from './ui.js';

const KEY = 'hub.ai';
export const PROVIDERS = {
  gemini: { label: 'Google Gemini', model: 'gemini-flash-latest', keyUrl: 'https://aistudio.google.com/apikey', search: 'Pesquisa do Google (grounding)' },
  openrouter: { label: 'OpenRouter', model: 'openrouter/auto', keyUrl: 'https://openrouter.ai/keys', search: 'Plugin de busca na web' },
};
const DEFAULTS = { provider: 'gemini', keys: {}, models: {}, search: false, acMode: 'off', acModel: '', acDaily: 150, staleMonths: 6 };

export function cfg() {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || '{}');
    if (raw.autocomplete === true && !raw.acMode) raw.acMode = 'auto';   // migra a opção antiga (liga/desliga)
    return { ...DEFAULTS, ...raw };
  } catch { return { ...DEFAULTS }; }
}
// contador diário de sugestões do autocomplete (trava de segurança contra gasto inesperado)
const CK = 'hub.ai.count';
const today = () => new Date().toISOString().slice(0, 10);
export function acUsed() { try { const o = JSON.parse(localStorage.getItem(CK) || '{}'); return o.d === today() ? o.n : 0; } catch { return 0; } }
export function acBump() { try { localStorage.setItem(CK, JSON.stringify({ d: today(), n: acUsed() + 1 })); } catch { /* ignora */ } }
export function saveCfg(patch) {
  const c = { ...cfg(), ...patch };
  try { localStorage.setItem(KEY, JSON.stringify(c)); } catch { /* ignora */ }
  return c;
}
export const isConfigured = () => { const c = cfg(); return !!c.keys?.[c.provider]; };
const modelOf = (c, override) => (override || c.models?.[c.provider] || PROVIDERS[c.provider].model).replace(/^models\//, '');

export class AiError extends Error {}
const explain = (status, body) => {
  const msg = body?.error?.message || body?.error || '';
  if (status === 401 || status === 403) return 'Chave recusada. Confira a chave e as permissões em Configurar IA.';
  if (status === 429) return 'Limite de uso atingido. Espere um pouco ou troque de modelo/provedor.';
  if (status === 404) return 'Modelo não encontrado. Escolha outro em Configurar IA.';
  if (status === 400) return 'O provedor recusou o pedido' + (msg ? `: ${String(msg).slice(0, 160)}` : '.');
  return `Erro do provedor (${status})${msg ? ': ' + String(msg).slice(0, 160) : ''}`;
};

/** Chama a IA. Devolve { text, sources:[{url,title}] }. `search` liga a pesquisa na web do provedor. */
export async function complete({ system = '', prompt, temperature = 0.4, maxTokens = 2048, search = false, model, signal } = {}) {
  const c = cfg(); const key = c.keys?.[c.provider];
  if (!key) throw new AiError('Configure a chave da IA primeiro.');
  let res;
  try {
    if (c.provider === 'gemini') {
      const body = {
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: { temperature, maxOutputTokens: maxTokens },
        ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
        ...(search ? { tools: [{ google_search: {} }] } : {}),
      };
      res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelOf(c, model))}:generateContent`, {
        method: 'POST', signal, headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key }, body: JSON.stringify(body) });
    } else {
      const body = {
        model: modelOf(c, model), temperature, max_tokens: maxTokens,
        messages: [...(system ? [{ role: 'system', content: system }] : []), { role: 'user', content: prompt }],
        ...(search ? { plugins: [{ id: 'web' }] } : {}),
      };
      res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST', signal, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}`, 'X-Title': 'Hub Transmissao' }, body: JSON.stringify(body) });
    }
  } catch (e) {
    if (e.name === 'AbortError') throw e;
    throw new AiError('Sem conexão com o provedor de IA. Verifique a internet.');
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new AiError(explain(res.status, data));
  if (c.provider === 'gemini') {
    const cand = data?.candidates?.[0];
    const text = (cand?.content?.parts || []).map((p) => p.text || '').join('').trim();
    if (!text) throw new AiError(data?.promptFeedback?.blockReason ? 'A IA recusou este conteúdo.' : 'A IA não devolveu texto.');
    const sources = (cand?.groundingMetadata?.groundingChunks || []).map((g) => g.web).filter(Boolean).map((w) => ({ url: w.uri, title: w.title || w.uri }));
    return { text, sources: dedupe(sources) };
  }
  const msg = data?.choices?.[0]?.message;
  const text = (typeof msg?.content === 'string' ? msg.content : '').trim();
  if (!text) throw new AiError('A IA não devolveu texto.');
  const sources = (msg?.annotations || []).map((a) => a.url_citation).filter(Boolean).map((u) => ({ url: u.url, title: u.title || u.url }));
  return { text, sources: dedupe(sources) };
}
const dedupe = (a) => [...new Map(a.map((s) => [s.url, s])).values()];

/** Extrai JSON de uma resposta que pode vir com texto ou cercas ```json. */
export function parseJson(text) {
  const t = String(text).replace(/```(?:json)?/gi, '').trim();
  const pairs = [['[', ']'], ['{', '}']].map(([o, c]) => [t.indexOf(o), t.lastIndexOf(c)]).filter(([a, z]) => a >= 0 && z > a).sort((x, y) => x[0] - y[0]);
  for (const [a, z] of pairs) { try { return JSON.parse(t.slice(a, z + 1)); } catch { /* tenta o próximo */ } }
  throw new AiError('Não consegui entender a resposta da IA. Tente de novo.');
}

/** Tira cercas de código que a IA às vezes coloca em volta de markdown. */
export const cleanMd = (t) => String(t).replace(/^```(?:markdown|md)?\s*\n/i, '').replace(/\n```\s*$/i, '').trim();

/** Garante chave configurada; abre a configuração se faltar. */
export async function ensureConfigured() {
  if (isConfigured()) return true;
  toast('Configure a chave da IA para usar este recurso.', { ms: 2600 });
  await openAiSettings();
  return isConfigured();
}

/** Modal de configuração. Resolve quando fecha. */
export function openAiSettings() {
  return new Promise((resolve) => {
    let c = cfg();
    const status = h('p', { class: 'qr-note' });
    const dl = h('datalist', { id: 'ai-models' });
    const sel = h('select', { class: 'select', onchange: (e) => { c = saveCfg({ provider: e.target.value }); draw(); } },
      ...Object.entries(PROVIDERS).map(([k, p]) => h('option', { value: k, selected: k === c.provider }, p.label)));
    const keyIn = h('input', { class: 'input', type: 'password', autocomplete: 'off', placeholder: 'Cole a chave aqui', oninput: (e) => { c = saveCfg({ keys: { ...c.keys, [c.provider]: e.target.value.trim() } }); } });
    const modelIn = h('input', { class: 'input', list: 'ai-models', autocomplete: 'off', oninput: (e) => { c = saveCfg({ models: { ...c.models, [c.provider]: e.target.value.trim() } }); } });
    const keyLink = h('a', { target: '_blank', rel: 'noopener noreferrer' }, 'Criar chave');
    const check = (label, key, hint) => h('label', { class: 'qr-check ai-opt' }, h('input', { type: 'checkbox', checked: !!c[key], onchange: (e) => { c = saveCfg({ [key]: e.target.checked }); } }), h('span', {}, label, hint ? h('small', {}, hint) : null));
    const months = h('input', { class: 'input', type: 'number', min: 1, max: 60, style: { width: '90px' }, value: c.staleMonths, onchange: (e) => { c = saveCfg({ staleMonths: Math.max(1, Math.min(60, +e.target.value || 6)) }); } });
    const acModelIn = h('input', { class: 'input', list: 'ai-models', autocomplete: 'off', placeholder: 'mesmo modelo acima', value: c.acModel || '', oninput: (e) => { c = saveCfg({ acModel: e.target.value.trim() }); } });
    const acCap = h('input', { class: 'input', type: 'number', min: 10, max: 5000, style: { width: '110px' }, value: c.acDaily, onchange: (e) => { c = saveCfg({ acDaily: Math.max(10, Math.min(5000, +e.target.value || 150)) }); } });
    const searchLbl = h('span', {});
    const body = h('div', { class: 'qr-form' });
    function draw() {
      const p = PROVIDERS[c.provider];
      keyIn.value = c.keys?.[c.provider] || ''; modelIn.value = c.models?.[c.provider] || '';
      modelIn.placeholder = p.model; keyLink.href = p.keyUrl;
      searchLbl.textContent = p.search;
      loadModels();
    }
    async function loadModels() {
      dl.replaceChildren();
      const k = c.keys?.[c.provider]; const prov = c.provider;
      try {
        let ids = [];
        if (prov === 'gemini' && k) {
          const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=200', { headers: { 'x-goog-api-key': k } }); const d = await r.json();
          ids = (d.models || []).filter((m) => (m.supportedGenerationMethods || []).includes('generateContent')).map((m) => m.name.replace(/^models\//, ''));
        } else if (prov === 'openrouter') {
          const r = await fetch('https://openrouter.ai/api/v1/models'); const d = await r.json(); ids = (d.data || []).map((m) => m.id);
        }
        if (prov === c.provider) ids.slice(0, 400).forEach((id) => dl.append(h('option', { value: id })));
      } catch { /* a lista é opcional */ }
    }
    async function test() {
      status.textContent = 'Testando…';
      try { const r = await complete({ prompt: 'Responda apenas com a palavra: ok', maxTokens: 20, temperature: 0 }); status.textContent = `Funcionou. Resposta: "${r.text.slice(0, 40)}"`; }
      catch (e) { status.textContent = e.message; }
    }
    body.append(
      h('label', { class: 'qr-field' }, h('span', {}, 'Provedor'), sel),
      h('label', { class: 'qr-field' }, h('span', {}, 'Chave de API ', keyLink), keyIn),
      h('label', { class: 'qr-field' }, h('span', {}, 'Modelo (deixe vazio para o padrão)'), modelIn, dl),
      h('p', { class: 'qr-note' }, 'A chave fica só neste navegador. Ela não é enviada ao GitHub nem publicada no site; só vai para o provedor escolhido, nas chamadas de IA.'),
      h('div', { class: 'ai-sep' }),
      h('label', { class: 'qr-check ai-opt' }, h('input', { type: 'checkbox', checked: !!c.search, onchange: (e) => { c = saveCfg({ search: e.target.checked }); } }), h('span', {}, 'Pesquisar na web ao revisar (', searchLbl, ')', h('small', {}, 'Ajuda a achar informação ultrapassada. Gasta mais e demora mais.'))),
      h('label', { class: 'qr-field' }, h('span', {}, 'Autocomplete'),
        h('select', { class: 'select', onchange: (e) => { c = saveCfg({ acMode: e.target.value }); } },
          ...[['off', 'Desligado'], ['manual', 'Só quando eu pedir (Ctrl+Espaço): gasta menos'], ['auto', 'Automático ao pausar a digitação']].map(([k, l]) => h('option', { value: k, selected: c.acMode === k }, l)))),
      h('label', { class: 'qr-field' }, h('span', {}, 'Modelo do autocomplete (opcional: use um modelo mais barato, tipo "flash-lite")'), acModelIn),
      h('label', { class: 'qr-field' }, h('span', {}, 'Limite de sugestões por dia'), h('div', { class: 'ver-row' }, acCap, h('small', { class: 'muted' }, `Hoje: ${acUsed()} usadas`))),
      h('label', { class: 'qr-field' }, h('span', {}, 'Avisar página sem verificação há mais de (meses)'), months),
      status);
    draw();
    const m = modal({ title: 'Configurar IA', width: 520, body, onClose: () => resolve(), footer: [h('button', { class: 'btn', onclick: test }, 'Testar conexão'), h('span', { class: 'grow' }), h('button', { class: 'btn primary', onclick: () => m.close() }, 'Pronto')] });
  });
}

export const aiIcon = (n = 15) => icon('sparkles', n);
