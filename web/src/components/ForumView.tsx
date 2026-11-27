import { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, MessagesSquare, Plus } from 'lucide-react';
import { api } from '../lib/api';
import { useStore, set } from '../lib/store';
import { has, P } from '../lib/permissions';
import { Dialog, closeModal, openModal } from './Modal';
import type { Channel } from '../lib/types';

/** A "Tópicos" channel: the list of its topics. Each topic is a thread with its own conversation. */
export function ForumView({ channel }: { channel: Channel }) {
  const threads = useStore((s) => s.threads);
  const openThreadId = useStore((s) => s.openThreadId);
  const messages = useStore((s) => s.messages);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    setLoaded(false);
    api<Channel[]>(`/channels/${channel.id}/threads`)
      .then((list) => set((s) => ({ threads: { ...s.threads, ...Object.fromEntries(list.map((t) => [t.id, t])) } })))
      .catch(() => {})
      .finally(() => setLoaded(true));
  }, [channel.id]);

  // Messages already loaded in the app are fresher than the topic list fetched from the server.
  const topics = useMemo(() => Object.values(threads)
    .filter((t) => t.parentId === channel.id)
    .map((t) => {
      const last = messages[t.id]?.at(-1)?.createdAt;
      return last && (!t.lastMessageAt || last > t.lastMessageAt) ? { ...t, lastMessageAt: last } : t;
    })
    .sort((a, b) => (b.lastMessageAt ?? '9').localeCompare(a.lastMessageAt ?? '9')), [threads, messages, channel.id]);
  const canPost = has(channel.permissions, P.SEND_MESSAGES);

  return (
    <div className="chat forum">
      <header className="chat-header">
        <button className="icon-btn mobile-back" title="Voltar" onClick={() => set({ mobileView: 'nav' })}><ArrowLeft size={22} /></button>
        <MessagesSquare size={20} className="muted" />
        <h3>{channel.name}</h3>
        <div className="spacer" />
        {canPost && <button className="btn primary small" onClick={() => openModal(<NewTopicModal channel={channel} />)}><Plus size={16} /> Novo tópico</button>}
      </header>
      <div className="forum-list">
        {!loaded && topics.length === 0 ? <p className="muted">Carregando…</p>
          : topics.length === 0 ? <p className="muted forum-empty">Nenhum tópico ainda.{canPost && ' Clique em "Novo tópico" para começar a primeira conversa.'}</p>
          : topics.map((t) => (
            <button key={t.id} className={`forum-topic ${openThreadId === t.id ? 'active' : ''}`} onClick={() => set({ openThreadId: t.id })}>
              <strong>{t.name}</strong>
              <small className="muted">{t.lastMessageAt ? `Última mensagem: ${new Date(t.lastMessageAt).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}` : 'Sem mensagens ainda'}</small>
            </button>
          ))}
      </div>
    </div>
  );
}

function NewTopicModal({ channel }: { channel: Channel }) {
  const [title, setTitle] = useState('');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function create() {
    setBusy(true);
    try {
      const t = await api<Channel>(`/channels/${channel.id}/topics`, { body: { title } });
      set((s) => ({ threads: { ...s.threads, [t.id]: t }, openThreadId: t.id }));
      if (text.trim()) {
        const form = new FormData();
        form.append('content', text.trim());
        await api(`/channels/${t.id}/messages`, { form });
      }
      closeModal();
    } catch (e) { setError((e as Error).message); setBusy(false); }
  }

  return (
    <Dialog title="Novo tópico" footer={<><button className="btn ghost" onClick={closeModal}>Cancelar</button><button className="btn primary" onClick={create} disabled={!title.trim() || busy}>{busy ? 'Criando…' : 'Criar tópico'}</button></>}>
      <label>Título<input value={title} maxLength={100} onChange={(e) => setTitle(e.target.value)} placeholder="Sobre o que é este tópico?" autoFocus /></label>
      <label>Primeira mensagem (opcional)<textarea value={text} rows={4} maxLength={4000} onChange={(e) => setText(e.target.value)} /></label>
      {error && <p className="error">{error}</p>}
    </Dialog>
  );
}
