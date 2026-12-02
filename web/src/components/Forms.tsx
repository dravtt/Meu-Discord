import { ArrowDown, ArrowUp, Camera, CheckCircle2, ClipboardList, Clock, Download, Plus, RotateCcw, Trash2, Send } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api, ApiError, API_BASE, assetUrl, getToken } from '../lib/api';
import { uploadImage } from '../lib/upload';
import { readText, shrinkImage } from '../lib/ocr';
import { parseInvoice, type InvoiceGuess } from '../lib/invoiceParse';
import { openImageViewer } from './ImageViewer';
import { findChannel, memberName } from '../lib/store';
import type { Channel, Form, FormCardData, FormButtonData, FormField, FormFieldType, FormKind, FormPhoto, FormStatus, Message, Server } from '../lib/types';
import { closeModal, confirmDialog, Dialog, openModal } from './Modal';

const TYPE_LABEL: Record<FormFieldType, string> = {
  text: 'Texto curto', longtext: 'Texto longo', number: 'Número', date: 'Data', select: 'Lista de opções', items: 'Lista de itens e quantidades', photo: 'Foto (com leitura automática)', nif: 'NIF (10 dígitos)',
};
const STATUS_LABEL: Record<FormStatus, string> = { open: 'Aberto', progress: 'Em andamento', done: 'Resolvido' };

/** "1250000,5" -> "1 250 000,50" (Angola style: spaces between thousands, comma for cents). */
function money(v: string) {
  const t = v.replace(/[\s\u00a0]/g, '');
  const n = Number(t.includes(',') || /^-?\d{1,3}(\.\d{3})+$/.test(t) ? t.replace(/\./g, '').replace(',', '.') : t);
  return Number.isFinite(n) ? n.toLocaleString('pt-PT', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : v;
}

/** Groups the thousands while typing: 1254000,5 -> 1 254 000,5 (the server accepts the spaces). */
function groupNumber(raw: string) {
  let t = raw.replace(/[\s\u00a0]/g, '');
  if (!t.includes(',') && /\.\d{1,2}$/.test(t)) t = t.replace(/\.(\d{1,2})$/, ',$1');
  t = t.replace(/\./g, '');
  const neg = t.startsWith('-');
  t = t.replace(/[^\d,]/g, '');
  const i = t.indexOf(',');
  const int = (i < 0 ? t : t.slice(0, i)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  const dec = i < 0 ? '' : ',' + t.slice(i + 1).replace(/,/g, '').slice(0, 2);
  return (neg ? '-' : '') + int + dec;
}

/** The three companies and the colour that tells them apart on the cards. */
export const COMPANIES: { name: string; color: string }[] = [
  { name: 'Auto Control', color: '#3b82f6' },
  { name: 'Alê Cakes', color: '#ec4899' },
  { name: 'Nabrasa', color: '#f97316' },
];
const plain = (t: string) => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, '').toLowerCase();
function companyColor(name?: string): string | undefined {
  if (!name) return undefined;
  const k = plain(name);
  return COMPANIES.find((c) => plain(c.name) === k)?.color;
}
const coStyle = (name?: string) => { const c = companyColor(name); return c ? ({ '--co': c } as React.CSSProperties) : undefined; };

function when(iso: string) {
  return new Date(iso).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}

/* ------------------------------ in the chat ------------------------------ */

/** The message with a button that opens a form. */
export function FormButtonCard({ data }: { data: FormButtonData }) {
  return (
    <div className={`form-card button-card${companyColor(data.company) ? ' has-company' : ''}`} style={coStyle(data.company)}>
      {data.company && <span className="form-company">{data.company}</span>}
      <div className="form-card-head"><ClipboardList size={18} /><strong>{data.name}</strong></div>
      {data.description && <p className="form-card-desc">{data.description}</p>}
      <button className="btn primary" onClick={() => openModal(<FillForm formId={data.formId} />)}>{data.buttonLabel}</button>
    </div>
  );
}

/** A submitted form, shown as a card with its status and buttons for whoever resolves it. */
export function FormCardView({ message, canManage }: { message: Message; canManage: boolean }) {
  const data = message.data as FormCardData;
  const serverId = findChannel(message.channelId)?.serverId;
  const [busy, setBusy] = useState(false);
  const record = data.kind === 'record';
  const setStatus = async (status: FormStatus) => {
    setBusy(true);
    try { await api(`/channels/${message.channelId}/messages/${message.id}/status`, { method: 'POST', body: { status } }); } finally { setBusy(false); }
  };
  return (
    <div className={`form-card submitted ${data.status}${companyColor(data.company) ? ' has-company' : ''}`} style={coStyle(data.company)}>
      <div className="form-card-head">
        <ClipboardList size={18} /><strong>{data.formName}</strong>
        {data.company && <span className="form-company">{data.company}</span>}
        {!record && <span className={`form-status ${data.status}`}>{STATUS_LABEL[data.status]}</span>}
      </div>
      <dl className="form-answers">
        {data.fields.map((f, i) => (
          <div key={i} className={f.type === 'items' || f.type === 'longtext' || f.type === 'photo' ? 'wide' : ''}>
            <dt>{f.label}</dt>
            <dd>
              {f.type === 'photo' && typeof f.value === 'object' && !Array.isArray(f.value)
                ? <img className="form-photo" src={assetUrl((f.value as FormPhoto).thumb)} alt={f.label} onClick={() => openImageViewer(assetUrl((f.value as FormPhoto).url), `${f.label}.jpg`)} />
                : Array.isArray(f.value)
                ? <ul>{f.value.map((r, j) => <li key={j}><span>{r.name}</span>{r.qty && <b>{r.qty}</b>}</li>)}</ul>
                : f.type === 'date' ? new Date(`${f.value as string}T12:00:00`).toLocaleDateString('pt-BR') : f.type === 'number' ? money(f.value as string) : (f.value as string)}
            </dd>
          </div>
        ))}
      </dl>
      <div className="form-card-foot">
        <small>{record ? 'Lançado por' : 'Pedido de'} {memberName(serverId, message.author)} · {when(message.createdAt)}</small>
        {!record && data.statusBy && data.statusAt && <small className={`by ${data.status}`}>{data.status === 'done' ? <CheckCircle2 size={13} /> : <Clock size={13} />} {STATUS_LABEL[data.status]} por {data.statusBy.name} · {when(data.statusAt)}</small>}
      </div>
      {canManage && !record && (
        <div className="form-card-actions">
          {data.status === 'open' && <button className="btn small" disabled={busy} onClick={() => setStatus('progress')}><Clock size={14} /> Em andamento</button>}
          {data.status !== 'done' && <button className="btn small primary" disabled={busy} onClick={() => setStatus('done')}><CheckCircle2 size={14} /> Resolvido</button>}
          {data.status !== 'open' && <button className="btn small ghost" disabled={busy} onClick={() => setStatus('open')}><RotateCcw size={14} /> Reabrir</button>}
        </div>
      )}
    </div>
  );
}

/* ------------------------------ filling in ------------------------------ */

type Value = string | { name: string; qty: string }[] | FormPhoto | null;

export function FillForm({ formId }: { formId: string }) {
  const [form, setForm] = useState<Form | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [values, setValues] = useState<Record<string, Value>>({});
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const [suggested, setSuggested] = useState<Set<string>>(new Set());

  useEffect(() => {
    api<Form>(`/forms/${formId}`).then((f) => {
      setForm(f);
      setValues(Object.fromEntries(f.fields.map((x) => [x.id, x.type === 'items' ? [{ name: '', qty: '' }] : x.type === 'photo' ? null : ''])));
    }).catch((e) => setError(e instanceof ApiError ? e.message : 'Não foi possível abrir o formulário'));
  }, [formId]);

  if (sent) {
    return (
      <Dialog title="Enviado!" footer={<button className="btn primary" onClick={closeModal}>Fechar</button>}>
        <p>Seu pedido foi enviado. Você vai receber um aviso quando alguém assumir ou resolver.</p>
      </Dialog>
    );
  }
  if (!form) return <Dialog title="Formulário">{error ? <p className="error">{error}</p> : <p className="muted">Carregando…</p>}</Dialog>;

  const set1 = (id: string, v: Value) => { setValues((s) => ({ ...s, [id]: v })); setSuggested((s) => { if (!s.has(id)) return s; const n = new Set(s); n.delete(id); return n; }); };
  /** Fills the empty fields with what was read from the photo, and marks them so the person checks them. */
  const applyGuess = (g: InvoiceGuess) => {
    const mark = new Set<string>();
    const next: Record<string, Value> = {};
    for (const f of form.fields) {
      if (f.type === 'items') {
        const empty = (values[f.id] as { name: string }[]).every((r) => !r.name.trim());
        if (g.items?.length && empty) { next[f.id] = g.items; mark.add(f.id); }
        continue;
      }
      if (f.type === 'photo' || f.type === 'select' || f.type === 'longtext') continue;
      if (values[f.id]) continue;
      const l = f.label.toLowerCase();
      let v: string | undefined;
      if (f.type === 'number' && /\biva\b|imposto/.test(l)) v = g.iva;
      else if (f.type === 'number' && /sub\s*-?\s*total|il[ií]quido|base/.test(l)) v = g.subtotal;
      else if (f.type === 'number' && /valor|total|quantia|pre[cç]o/.test(l)) v = g.amount;
      else if (f.type === 'date' && /venc|pagamento|data/.test(l)) v = g.dueDate;
      else if (f.type === 'nif') v = g.nif;
      else if (f.type === 'text' && /fornecedor|empresa|emitente|benefici|nome/.test(l)) v = g.supplier;
      else if (f.type === 'text' && /n[uú]mero|nota|nf|fatura|factura/.test(l)) v = g.documentNumber;
      if (v) { next[f.id] = f.type === 'number' ? groupNumber(v) : v; mark.add(f.id); }
    }
    setValues((s) => ({ ...s, ...next }));
    setSuggested(mark);
  };
  const submit = async () => {
    setSending(true); setError(null);
    try {
      await api(`/forms/${form.id}/submit`, { method: 'POST', body: { values } });
      setSent(true);
    } catch (e) { setError(e instanceof ApiError ? e.message : 'Não foi possível enviar'); } finally { setSending(false); }
  };

  return (
    <Dialog title={form.company ? `${form.company} · ${form.name}` : form.name} footer={<>
      <button className="btn ghost" onClick={closeModal}>Cancelar</button>
      <button className="btn primary" disabled={sending} onClick={submit}><Send size={15} /> Enviar</button>
    </>}>
      {form.description && <p className="muted">{form.description}</p>}
      {form.fields.map((f) => (
        <label key={f.id} className={suggested.has(f.id) ? 'suggested' : ''}><span>{f.label}{f.required && <span className="req"> *</span>}{suggested.has(f.id) && <em className="sug"> sugerido pela foto, confira</em>}</span>
          {f.type === 'text' && <input value={values[f.id] as string} maxLength={500} onChange={(e) => set1(f.id, e.target.value)} />}
          {f.type === 'longtext' && <textarea rows={3} value={values[f.id] as string} maxLength={2000} onChange={(e) => set1(f.id, e.target.value)} />}
          {f.type === 'nif' && <input inputMode="numeric" maxLength={10} placeholder="10 dígitos" value={values[f.id] as string} onChange={(e) => set1(f.id, e.target.value.replace(/\D/g, '').slice(0, 10))} />}
          {f.type === 'number' && <input inputMode="decimal" value={values[f.id] as string} onChange={(e) => set1(f.id, groupNumber(e.target.value))} />}
          {f.type === 'date' && <input type="date" value={values[f.id] as string} onChange={(e) => set1(f.id, e.target.value)} />}
          {f.type === 'select' && (
            <select value={values[f.id] as string} onChange={(e) => set1(f.id, e.target.value)}>
              <option value="">Escolha…</option>
              {f.options.map((o) => <option key={o} value={o}>{o}</option>)}
            </select>
          )}
          {f.type === 'photo' && <PhotoField value={values[f.id] as FormPhoto | null} onChange={(v) => set1(f.id, v)} onText={(t) => applyGuess(parseInvoice(t))} />}
          {f.type === 'items' && <ItemsEditor rows={values[f.id] as { name: string; qty: string }[]} onChange={(r) => set1(f.id, r)} />}
        </label>
      ))}
      {error && <p className="error">{error}</p>}
    </Dialog>
  );
}

/** Choose or take a photo: it is shrunk, uploaded and read on this device to suggest the other fields. */
function PhotoField({ value, onChange, onText }: { value: FormPhoto | null; onChange: (v: FormPhoto | null) => void; onText: (t: string) => void }) {
  const [state, setState] = useState<'idle' | 'sending' | 'reading' | 'done' | 'failed'>('idle');
  const [error, setError] = useState<string | null>(null);
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const pick = async (file: File | undefined) => {
    if (!file) return;
    setError(null); setState('sending');
    try {
      const { full, thumb } = await shrinkImage(file);
      setBlobUrl(URL.createObjectURL(thumb));
      const [url, thumbUrl] = await Promise.all([uploadImage(full), uploadImage(thumb)]);
      onChange({ url, thumb: thumbUrl });
      setState('reading');
      try { onText(await readText(full)); setState('done'); } catch { setState('failed'); }
    } catch (e) { setState('idle'); setError(e instanceof ApiError ? e.message : 'Não foi possível enviar a foto'); }
  };
  const label = { idle: '', sending: 'Enviando a foto…', reading: 'Lendo a foto… (na primeira vez, baixa o leitor, pode levar um pouco)', done: 'Foto lida. Confira os campos marcados.', failed: 'Não consegui ler a foto, preencha à mão.' }[state];
  return (
    <div className="photo-field">
      {(blobUrl || value) && <img className="form-photo" src={blobUrl ?? assetUrl(value!.thumb)} alt="Foto" />}
      <label className="btn small file-btn"><Camera size={14} /> {value ? 'Trocar foto' : 'Tirar ou escolher foto'}
        <input type="file" accept="image/*" hidden onChange={(e) => { void pick(e.target.files?.[0]); e.target.value = ''; }} />
      </label>
      {label && <small className="muted">{label}</small>}
      {error && <small className="error">{error}</small>}
    </div>
  );
}

function ItemsEditor({ rows, onChange }: { rows: { name: string; qty: string }[]; onChange: (r: { name: string; qty: string }[]) => void }) {
  const upd = (i: number, patch: Partial<{ name: string; qty: string }>) => onChange(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  return (
    <div className="items-editor">
      {rows.map((r, i) => (
        <div key={i} className="items-row">
          <input placeholder="Item" value={r.name} maxLength={100} onChange={(e) => upd(i, { name: e.target.value })} />
          <input placeholder="Qtd." value={r.qty} maxLength={20} onChange={(e) => upd(i, { qty: e.target.value })} />
          <button type="button" className="icon-btn" title="Remover" onClick={() => onChange(rows.length > 1 ? rows.filter((_, j) => j !== i) : [{ name: '', qty: '' }])}><Trash2 size={16} /></button>
        </div>
      ))}
      {rows.length < 30 && <button type="button" className="btn small" onClick={() => onChange([...rows, { name: '', qty: '' }])}><Plus size={14} /> Adicionar item</button>}
    </div>
  );
}

/* ------------------------------ admin: build forms ------------------------------ */

const newId = () => Math.random().toString(36).slice(2, 10);
const blankField = (): FormField => ({ id: newId(), label: '', type: 'text', required: false, options: [] });
const textChannels = (server: Server): Channel[] => server.channels.filter((c) => c.type === 'text');

export function FormsManager({ server }: { server: Server }) {
  const [forms, setForms] = useState<Form[] | null>(null);
  const reload = () => api<Form[]>(`/servers/${server.id}/forms`).then(setForms).catch(() => setForms([]));
  useEffect(() => { void reload(); }, [server.id]);
  const [editing, setEditing] = useState<Form | 'new' | null>(null);

  if (editing) return <FormEditor server={server} form={editing === 'new' ? null : editing} onDone={() => { setEditing(null); void reload(); }} />;
  const nameOf = (id: string | null) => server.channels.find((c) => c.id === id)?.name;
  return (
    <section>
      <h2>Formulários</h2>
      <p className="muted">Crie formulários (pedido de compra, estoque em falta, encomenda…) e coloque um botão em um canal. As respostas chegam como cartões no canal que você escolher.</p>
      <button className="btn primary" onClick={() => setEditing('new')}><Plus size={15} /> Novo formulário</button>
      {forms?.length === 0 && <p className="muted">Nenhum formulário ainda.</p>}
      {[...new Set((forms ?? []).map((f) => f.company))].sort((a, b) => (a || '\uffff').localeCompare(b || '\uffff')).map((co) => (
        <div key={co}>
        <h3 className="form-group">{co || 'Sem empresa'}</h3>
        {forms!.filter((f) => f.company === co).map((f) => (
        <div key={f.id} className="form-list-item">
          <div>
            <strong>{f.name}</strong>
            <small className="muted">{f.kind === 'record' ? 'Registro (só consulta) · ' : 'Pedido · '}{f.fields.length} campos · respostas em {f.targetChannelId ? `#${nameOf(f.targetChannelId) ?? '?'}` : 'nenhum canal (escolha um)'}</small>
          </div>
          <div className="row gap">
            <button className="btn small" onClick={() => openModal(<PostButton server={server} form={f} />)}>Enviar botão para um canal</button>
            <button className="btn small" onClick={() => openModal(<ExportForm form={f} />)}><Download size={14} /> Planilha</button>
            <button className="btn small" onClick={() => setEditing(f)}>Editar</button>
            <button className="btn small ghost danger" onClick={() => confirmDialog('Excluir formulário', `Excluir "${f.name}"? Os pedidos já enviados continuam nos canais, mas o botão deixa de funcionar.`, 'Excluir', async () => { await api(`/forms/${f.id}`, { method: 'DELETE' }); void reload(); })}>Excluir</button>
          </div>
        </div>
        ))}
        </div>
      ))}
    </section>
  );
}

/** Downloads the answers of a month as a spreadsheet file. */
function ExportForm({ form }: { form: Form }) {
  const now = new Date();
  const [month, setMonth] = useState(`${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const download = async () => {
    setBusy(true); setError(null);
    try {
      const res = await fetch(`${API_BASE}/api/forms/${form.id}/export${month ? `?month=${month}` : ''}`, { headers: { Authorization: `Bearer ${getToken() ?? ''}` } });
      if (!res.ok) throw new Error('Não foi possível gerar a planilha');
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement('a');
      a.href = url; a.download = `${form.name.replace(/[^\w-]+/g, '_')}${month ? `_${month}` : ''}.xlsx`;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      closeModal();
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <Dialog title="Baixar planilha" footer={<>
      <button className="btn ghost" onClick={closeModal}>Cancelar</button>
      <button className="btn primary" disabled={busy} onClick={download}><Download size={15} /> Baixar</button>
    </>}>
      <p className="muted">Todas as respostas de "{form.name}" do mês escolhido, em um arquivo do Excel, com a miniatura da foto em cada linha. Deixe o mês vazio para baixar tudo.</p>
      <label>Mês<input type="month" value={month} onChange={(e) => setMonth(e.target.value)} /></label>
      {error && <p className="error">{error}</p>}
    </Dialog>
  );
}

function PostButton({ server, form }: { server: Server; form: Form }) {
  const channels = textChannels(server);
  const [channelId, setChannelId] = useState(channels[0]?.id ?? '');
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <Dialog title="Enviar botão para um canal" footer={done ? <button className="btn primary" onClick={closeModal}>Fechar</button> : <>
      <button className="btn ghost" onClick={closeModal}>Cancelar</button>
      <button className="btn primary" disabled={!channelId} onClick={async () => {
        try { await api(`/forms/${form.id}/post`, { method: 'POST', body: { channelId } }); setDone(true); } catch (e) { setError(e instanceof ApiError ? e.message : 'Não foi possível enviar'); }
      }}>Enviar</button>
    </>}>
      {done ? <p>Pronto! O botão "{form.buttonLabel}" foi colocado no canal. Dica: fixe a mensagem para ela não se perder.</p> : <>
        <p className="muted">O botão do formulário "{form.name}" será postado neste canal:</p>
        <select value={channelId} onChange={(e) => setChannelId(e.target.value)}>
          {channels.map((c) => <option key={c.id} value={c.id}>#{c.name}</option>)}
        </select>
        {error && <p className="error">{error}</p>}
      </>}
    </Dialog>
  );
}

function FormEditor({ server, form, onDone }: { server: Server; form: Form | null; onDone: () => void }) {
  const [name, setName] = useState(form?.name ?? '');
  const [description, setDescription] = useState(form?.description ?? '');
  const [buttonLabel, setButtonLabel] = useState(form?.buttonLabel ?? 'Preencher');
  const [kind, setKind] = useState<FormKind>(form?.kind ?? 'request');
  const [company, setCompany] = useState(form?.company ?? '');
  const [target, setTarget] = useState(form?.targetChannelId ?? '');
  const [fields, setFields] = useState<FormField[]>(form?.fields ?? [{ ...blankField(), label: 'Item', type: 'text', required: true }]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const upd = (i: number, patch: Partial<FormField>) => setFields((fs) => fs.map((f, j) => (j === i ? { ...f, ...patch } : f)));
  const move = (i: number, d: number) => setFields((fs) => { const n = [...fs]; const j = i + d; if (j < 0 || j >= n.length) return fs; [n[i], n[j]] = [n[j], n[i]]; return n; });

  const save = async () => {
    setError(null);
    if (!name.trim()) return setError('Dê um nome ao formulário');
    if (!target) return setError('Escolha o canal que vai receber as respostas');
    if (fields.some((f) => !f.label.trim())) return setError('Todo campo precisa de um nome');
    if (fields.some((f) => f.type === 'select' && f.options.length === 0)) return setError('Campos de lista precisam de pelo menos uma opção');
    setSaving(true);
    try {
      const body = { name, description, buttonLabel, kind, company, targetChannelId: target, fields };
      if (form) await api(`/forms/${form.id}`, { method: 'PUT', body }); else await api(`/servers/${server.id}/forms`, { method: 'POST', body });
      onDone();
    } catch (e) { setError(e instanceof ApiError ? e.message : 'Não foi possível salvar'); } finally { setSaving(false); }
  };

  return (
    <section>
      <h2>{form ? 'Editar formulário' : 'Novo formulário'}</h2>
      <label>Empresa (define o nome e a cor da barra lateral)
        <select value={company} onChange={(e) => setCompany(e.target.value)}>
          <option value="">Sem empresa</option>
          {COMPANIES.map((c) => <option key={c.name} value={c.name}>{c.name}</option>)}
          {company && !COMPANIES.some((c) => c.name === company) && <option value={company}>{company}</option>}
        </select>
      </label>
      <label>Tipo
        <select value={kind} onChange={(e) => setKind(e.target.value as FormKind)}>
          <option value="request">Pedido: tem situação (Aberto, Em andamento, Resolvido)</option>
          <option value="record">Registro: só para consultar, sem situação (ex.: faturas)</option>
        </select>
      </label>
      <label>Nome<input value={name} maxLength={80} placeholder="Ex.: Estoque em falta" onChange={(e) => setName(e.target.value)} /></label>
      <label>Descrição (opcional)<input value={description} maxLength={300} placeholder="Ex.: Liste tudo que acabou" onChange={(e) => setDescription(e.target.value)} /></label>
      <label>Texto do botão<input value={buttonLabel} maxLength={40} onChange={(e) => setButtonLabel(e.target.value)} /></label>
      <label>Canal que recebe as respostas
        <select value={target} onChange={(e) => setTarget(e.target.value)}>
          <option value="">Escolha…</option>
          {textChannels(server).map((c) => <option key={c.id} value={c.id}>#{c.name}</option>)}
        </select>
      </label>
      <h3>Campos</h3>
      {fields.map((f, i) => (
        <div key={f.id} className="field-editor">
          <div className="row gap">
            <input className="grow" placeholder="Nome do campo" value={f.label} maxLength={80} onChange={(e) => upd(i, { label: e.target.value })} />
            <select value={f.type} onChange={(e) => upd(i, { type: e.target.value as FormFieldType })}>
              {(Object.keys(TYPE_LABEL) as FormFieldType[]).map((t) => <option key={t} value={t}>{TYPE_LABEL[t]}</option>)}
            </select>
          </div>
          {f.type === 'select' && <textarea rows={2} placeholder="Uma opção por linha" value={f.options.join('\n')} onChange={(e) => upd(i, { options: e.target.value.split('\n').map((x) => x.trim()).filter(Boolean).slice(0, 20) })} />}
          <div className="row gap between">
            <label className="check"><input type="checkbox" checked={f.required} onChange={(e) => upd(i, { required: e.target.checked })} /> Obrigatório</label>
            <span className="row gap">
              <button className="icon-btn" title="Subir" onClick={() => move(i, -1)}><ArrowUp size={16} /></button>
              <button className="icon-btn" title="Descer" onClick={() => move(i, 1)}><ArrowDown size={16} /></button>
              <button className="icon-btn danger" title="Remover campo" disabled={fields.length === 1} onClick={() => setFields((fs) => fs.filter((_, j) => j !== i))}><Trash2 size={16} /></button>
            </span>
          </div>
        </div>
      ))}
      {fields.length < 15 && <button className="btn small" onClick={() => setFields((fs) => [...fs, blankField()])}><Plus size={14} /> Adicionar campo</button>}
      {error && <p className="error">{error}</p>}
      <div className="row gap"><button className="btn primary" disabled={saving} onClick={save}>Salvar</button><button className="btn ghost" onClick={onDone}>Cancelar</button></div>
    </section>
  );
}
