import { io, type Socket } from 'socket.io-client';
import { API_BASE, api, getToken } from './api';
import { addMessage, applyUserUpdate, findChannel, get, patchServer, removeMessage, removeServer, set, updateMessage, upsertMember, upsertRole, upsertServer } from './store';
import type { Channel, Member, Message, Relationship, Role, Server, User, VoiceState } from './types';
import { notifyForMessage, notifyFormStatus, notifyIncomingCall } from './notify';
import { onRingStopped, useCall, useIncomingCall } from './voice';
import { resumeCall } from './session';
import { signOutWith } from './accounts';
import { loadServerSounds, onSoundPlayed, useServerSounds } from './soundboard';

function recipientName(channelId: string, userId: string) {
  return findChannel(channelId)?.recipients?.find((u) => u.id === userId)?.displayName;
}

function ring(r: { channelId: string; callerId: string }) {
  if (useCall.getState().channelId === r.channelId) return;
  useIncomingCall.setState(r, true);
  notifyIncomingCall(r.channelId, recipientName(r.channelId, r.callerId) ?? 'Alguém');
}

export let socket: Socket | null = null;

export async function refreshServer(serverId: string) {
  try { upsertServer(await api<Server>(`/servers/${serverId}`)); } catch { removeServer(serverId); }
}

export function connectSocket() {
  socket = io(API_BASE || undefined, { auth: { token: getToken() }, transports: ['websocket'] });

  socket.on('ready', (data: { voiceStates: VoiceState[]; rings?: { channelId: string; callerId: string }[] }) => {
    const voiceStates: Record<string, VoiceState> = {};
    for (const v of data.voiceStates) voiceStates[v.userId] = v;
    set({ voiceStates });
    if (data.rings?.[0]) ring(data.rings[0]);
    resumeCall();
  });
  socket.on('call:ring', ring);
  socket.on('soundboard:play', onSoundPlayed);
  socket.on('soundboard:update', ({ serverId }: { serverId: string }) => { if (useServerSounds.getState()[serverId]) void loadServerSounds(serverId); });
  socket.on('call:stop', ({ channelId, reason }: { channelId: string; reason: string }) => onRingStopped(channelId, reason));
  socket.on('call:declined', ({ channelId, userId }: { channelId: string; userId: string }) => {
    const channel = findChannel(channelId);
    // In a group call one "no" does not end the ringing; the server sends call:stop when everyone said no.
    if (channel?.type === 'dm') onRingStopped(channelId, 'declined', recipientName(channelId, userId));
  });
  // After a reconnect, reload what we may have missed.
  socket.io.on('reconnect', () => { void bootstrap(); });

  socket.on('message:create', (m: Message) => {
    const viewing = currentChannelId() === m.channelId && document.hasFocus();
    addMessage(m);
    set((s) => {
      const me = s.me?.id;
      const rs = s.readStates[m.channelId] ?? { channelId: m.channelId, unread: false, mentions: 0 };
      const mentioned = m.mentionEveryone || (me ? m.mentions.includes(me) : false);
      const channel = findChannel(m.channelId);
      const isDm = channel?.type === 'dm' || channel?.type === 'group_dm';
      const typing = { ...s.typing, [m.channelId]: { ...(s.typing[m.channelId] ?? {}) } };
      delete typing[m.channelId][m.author.id];
      if (m.author.id === me || viewing) return { typing };
      return {
        typing,
        readStates: { ...s.readStates, [m.channelId]: { ...rs, unread: true, mentions: rs.mentions + (mentioned || isDm ? 1 : 0) } },
      };
    });
    if (currentChannelId() === m.channelId && document.hasFocus()) void api(`/channels/${m.channelId}/ack`, { method: 'POST' }).catch(() => {});
    const channel = findChannel(m.channelId);
    if (channel && (channel.type === 'dm' || channel.type === 'group_dm')) {
      set((s) => ({ dms: { ...s.dms, [channel.id]: { ...channel, lastMessageAt: m.createdAt } } }));
    }
    notifyForMessage(m, viewing);
  });
  socket.on('form:status', (p: { formName: string; status: 'progress' | 'done'; byName: string }) => notifyFormStatus(p.formName, p.status, p.byName));
  socket.on('message:update', (m: Message) => updateMessage(m));
  socket.on('message:delete', ({ id, channelId }: { id: string; channelId: string }) => removeMessage(channelId, id));
  socket.on('reaction:update', ({ channelId, messageId, reactions }: { channelId: string; messageId: string; reactions: { emoji: string; count: number; users: string[] }[] }) => {
    const me = get().me?.id ?? '';
    set((s) => {
      const list = s.messages[channelId];
      if (!list) return {};
      return {
        messages: {
          ...s.messages,
          [channelId]: list.map((m) => (m.id === messageId ? { ...m, reactions: reactions.map((r) => ({ emoji: r.emoji, count: r.count, me: r.users.includes(me) })) } : m)),
        },
      };
    });
  });

  socket.on('typing', ({ channelId, userId }: { channelId: string; userId: string }) => {
    set((s) => ({ typing: { ...s.typing, [channelId]: { ...(s.typing[channelId] ?? {}), [userId]: Date.now() + 8000 } } }));
  });

  socket.on('presence', ({ userId, status, customStatus, activity }) => {
    set((s) => ({ presence: { ...s.presence, [userId]: { status, customStatus, activity } } }));
  });

  socket.on('user:update', (u: User) => applyUserUpdate(u));
  socket.on('account:muted', ({ mutedUntil }: { mutedUntil: string | null }) => set((s) => ({ me: s.me && { ...s.me, mutedUntil } })));
  socket.on('account:banned', ({ reason }: { reason: string }) => signOutWith(`Esta conta foi suspensa${reason ? `: ${reason}` : '.'}`));

  socket.on('server:create', (srv: Server) => upsertServer(srv));
  socket.on('server:update', (srv: Partial<Server> & { id: string }) => patchServer(srv.id, (old) => ({ ...old, ...srv })));
  socket.on('server:delete', ({ id }: { id: string }) => removeServer(id));
  socket.on('server:refresh', ({ serverId }: { serverId: string }) => { void refreshServer(serverId); });
  socket.on('channel:delete', ({ id }: { id: string }) => {
    set((s) => {
      const { [id]: _gone, ...threads } = s.threads;
      const messages = Object.fromEntries(Object.entries(s.messages)
        .filter(([cid]) => cid !== id)
        .map(([cid, list]) => [cid, list.some((m) => m.threadId === id) ? list.map((m) => (m.threadId === id ? { ...m, threadId: null } : m)) : list]));
      return {
        threads, messages,
        ...(s.openThreadId === id ? { openThreadId: null } : {}),
        ...(s.view.kind === 'server' && s.view.channelId === id ? { view: { kind: 'server', serverId: s.view.serverId } } : {}),
      };
    });
  });
  socket.on('member:add', (m: Member) => upsertMember(m));
  socket.on('member:update', (m: Member) => {
    upsertMember(m);
    // Our own roles changed: what we can see may have changed too.
    if (m.user.id === get().me?.id) void refreshServer(m.serverId);
  });
  socket.on('member:remove', ({ serverId, userId }: { serverId: string; userId: string }) => {
    patchServer(serverId, (srv) => ({ ...srv, members: srv.members.filter((m) => m.user.id !== userId) }));
  });
  socket.on('role:update', (r: Role) => { upsertRole(r); void refreshServer(r.serverId); });
  socket.on('role:delete', ({ serverId }: { serverId: string }) => { void refreshServer(serverId); });

  socket.on('thread:create', (t: Channel) => set((s) => ({ threads: { ...s.threads, [t.id]: t } })));

  socket.on('dm:create', (c: Channel) => set((s) => ({ dms: { ...s.dms, [c.id]: c } })));
  socket.on('dm:update', (c: Channel) => set((s) => ({ dms: { ...s.dms, [c.id]: c } })));
  socket.on('dm:delete', ({ id }: { id: string }) => set((s) => {
    const dms = { ...s.dms };
    delete dms[id];
    return { dms, view: s.view.kind === 'home' && s.view.dmId === id ? { kind: 'home' } : s.view };
  }));
  socket.on('relationships', (relationships: Relationship[]) => set({ relationships }));

  socket.on('voice:state', (v: VoiceState & { left: boolean }) => {
    set((s) => {
      const voiceStates = { ...s.voiceStates };
      if (v.left) { if (voiceStates[v.userId]?.channelId === v.channelId) delete voiceStates[v.userId]; }
      else voiceStates[v.userId] = v;
      return { voiceStates };
    });
  });
}

export function currentChannelId(): string | undefined {
  const s = get();
  if (s.openThreadId) return s.openThreadId;
  return s.view.kind === 'home' ? s.view.dmId : s.view.channelId;
}

export async function bootstrap() {
  const [me, servers, dms, relationships, readStates] = await Promise.all([
    api('/users/@me'), api<{ id: string }[]>('/servers'), api<Channel[]>('/dms'), api<Relationship[]>('/relationships'), api<{ channelId: string; unread: boolean; mentions: number }[]>('/read-states'),
  ]);
  const presence: Record<string, any> = { [me.id]: { status: me.status, customStatus: me.customStatus, activity: me.activity } };
  for (const r of relationships) presence[r.user.id] = { status: r.user.status, customStatus: r.user.customStatus, activity: r.user.activity };
  for (const dm of dms) for (const u of dm.recipients ?? []) presence[u.id] = { status: u.status, customStatus: u.customStatus, activity: u.activity };
  set((s) => ({
    me,
    relationships,
    dms: Object.fromEntries(dms.map((d) => [d.id, d])),
    readStates: Object.fromEntries(readStates.map((r) => [r.channelId, r])),
    presence: { ...s.presence, ...presence },
    // Drop cached history so a reconnect does not show stale messages.
    messages: {},
    hasMore: {},
  }));
  const snapshots = await Promise.all(servers.map((s) => api<Server>(`/servers/${s.id}`)));
  // The user's own rail order first; servers they never placed keep the server's order at the end.
  const order: string[] = me.serverOrder ?? [];
  const rank = (id: string) => { const i = order.indexOf(id); return i < 0 ? order.length : i; };
  snapshots.sort((a, b) => rank(a.id) - rank(b.id));
  set({ serverOrder: [] });
  for (const snap of snapshots) upsertServer(snap);
}
