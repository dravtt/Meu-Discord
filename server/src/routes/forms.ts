import { Router } from 'express';
import { z } from 'zod';
import { one, query } from '../db.js';
import { requireAuth, uid } from '../auth.js';
import { badRequest, notFound } from '../errors.js';
import { getChannel, P, requireChannel, requireServer } from '../permissions.js';
import { emitToChannel, emitToUser } from '../realtime.js';
import { rateLimit } from '../guard.js';
import { getPublicUser, loadMessage } from '../serializers.js';

/** Forms with a button: staff fill them in a pop-up and the answer lands as a card in a channel for the people who resolve it. */
export const formsRouter = Router();
formsRouter.use(requireAuth);

const FIELD_TYPES = ['text', 'longtext', 'number', 'date', 'select', 'items'] as const;
const fieldSchema = z.object({
  id: z.string().regex(/^[a-z0-9]{1,20}$/),
  label: z.string().trim().min(1).max(80),
  type: z.enum(FIELD_TYPES),
  required: z.boolean().default(false),
  options: z.array(z.string().trim().min(1).max(60)).max(20).default([]),
});
const formSchema = z.object({
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().max(300).default(''),
  buttonLabel: z.string().trim().min(1).max(40).default('Preencher'),
  fields: z.array(fieldSchema).min(1).max(15),
  targetChannelId: z.string().uuid().nullable().default(null),
});
type Field = z.infer<typeof fieldSchema>;

const serialize = (r: any) => ({
  id: r.id, serverId: r.server_id, name: r.name, description: r.description, buttonLabel: r.button_label,
  fields: r.fields, targetChannelId: r.target_channel_id,
});

async function assertTarget(serverId: string, channelId: string | null) {
  if (!channelId) return;
  const c = await one<{ server_id: string; type: string }>('SELECT server_id, type FROM channels WHERE id = $1', [channelId]);
  if (!c || c.server_id !== serverId || c.type !== 'text') throw badRequest('Escolha um canal de texto deste servidor para receber as respostas');
}

async function loadForm(id: string) {
  const form = await one('SELECT * FROM forms WHERE id = $1', [id]);
  if (!form) throw notFound('Formulário não encontrado');
  return form;
}

formsRouter.get('/servers/:serverId/forms', async (req, res) => {
  const serverId = String(req.params.serverId);
  await requireServer(serverId, uid(req), P.MANAGE_SERVER);
  res.json((await query('SELECT * FROM forms WHERE server_id = $1 ORDER BY created_at', [serverId])).map(serialize));
});

formsRouter.post('/servers/:serverId/forms', async (req, res) => {
  const serverId = String(req.params.serverId);
  await requireServer(serverId, uid(req), P.MANAGE_SERVER);
  const body = formSchema.parse(req.body);
  if ((await one<{ n: number }>('SELECT count(*)::int AS n FROM forms WHERE server_id = $1', [serverId]))!.n >= 50) throw badRequest('Limite de 50 formulários por servidor');
  await assertTarget(serverId, body.targetChannelId);
  const row = await one(
    `INSERT INTO forms (server_id, name, description, button_label, fields, target_channel_id, created_by)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7) RETURNING *`,
    [serverId, body.name, body.description, body.buttonLabel, JSON.stringify(body.fields), body.targetChannelId, uid(req)]);
  res.status(201).json(serialize(row));
});

formsRouter.put('/forms/:formId', async (req, res) => {
  const form = await loadForm(String(req.params.formId));
  await requireServer(form.server_id, uid(req), P.MANAGE_SERVER);
  const body = formSchema.parse(req.body);
  await assertTarget(form.server_id, body.targetChannelId);
  const row = await one(
    `UPDATE forms SET name = $2, description = $3, button_label = $4, fields = $5::jsonb, target_channel_id = $6 WHERE id = $1 RETURNING *`,
    [form.id, body.name, body.description, body.buttonLabel, JSON.stringify(body.fields), body.targetChannelId]);
  res.json(serialize(row));
});

formsRouter.delete('/forms/:formId', async (req, res) => {
  const form = await loadForm(String(req.params.formId));
  await requireServer(form.server_id, uid(req), P.MANAGE_SERVER);
  await query('DELETE FROM forms WHERE id = $1', [form.id]);
  res.status(204).end();
});

/** What the pop-up needs to show the form (any member of the server). */
formsRouter.get('/forms/:formId', async (req, res) => {
  const form = await loadForm(String(req.params.formId));
  await requireServer(form.server_id, uid(req));
  res.json(serialize(form));
});

/** Puts the button message in a channel. */
formsRouter.post('/forms/:formId/post', async (req, res) => {
  const form = await loadForm(String(req.params.formId));
  await requireServer(form.server_id, uid(req), P.MANAGE_SERVER);
  const { channelId } = z.object({ channelId: z.string().uuid() }).parse(req.body);
  const { channel } = await requireChannel(channelId, uid(req), P.SEND_MESSAGES);
  if (channel.server_id !== form.server_id || (channel.type !== 'text' && channel.type !== 'thread')) throw badRequest('Escolha um canal de texto deste servidor');
  const data = { type: 'form_button', formId: form.id, name: form.name, description: form.description, buttonLabel: form.button_label };
  const m = await one<{ id: string; created_at: string }>(
    'INSERT INTO messages (channel_id, author_id, content, data) VALUES ($1, $2, $3, $4::jsonb) RETURNING id, created_at',
    [channel.id, uid(req), form.name, JSON.stringify(data)]);
  await query('UPDATE channels SET last_message_at = $2 WHERE id = $1', [channel.id, m!.created_at]);
  const message = await loadMessage(m!.id, uid(req));
  await emitToChannel(channel, 'message:create', message);
  res.status(201).json(message);
});

function cleanValue(field: Field, raw: unknown): string | { name: string; qty: string }[] | null {
  const empty = raw === undefined || raw === null || raw === '' || (Array.isArray(raw) && raw.length === 0);
  if (field.type === 'items') {
    const rows = Array.isArray(raw) ? raw : [];
    const clean = rows
      .map((r) => ({ name: String(r?.name ?? '').trim().slice(0, 100), qty: String(r?.qty ?? '').trim().slice(0, 20) }))
      .filter((r) => r.name);
    if (clean.length > 30) throw badRequest(`Muitos itens em "${field.label}" (máximo 30)`);
    if (!clean.length) { if (field.required) throw badRequest(`Preencha: ${field.label}`); return null; }
    return clean;
  }
  if (empty) { if (field.required) throw badRequest(`Preencha: ${field.label}`); return null; }
  const v = String(raw).trim();
  if (field.type === 'text' && v.length > 500) throw badRequest(`"${field.label}" está muito longo`);
  if (field.type === 'longtext' && v.length > 2000) throw badRequest(`"${field.label}" está muito longo`);
  if (field.type === 'number' && !/^-?\d+([.,]\d+)?$/.test(v)) throw badRequest(`"${field.label}" precisa ser um número`);
  if (field.type === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw badRequest(`"${field.label}" precisa ser uma data`);
  if (field.type === 'select' && !field.options.includes(v)) throw badRequest(`Escolha uma opção em "${field.label}"`);
  return v;
}

/** Turns the answers into a card in the form's target channel. */
formsRouter.post('/forms/:formId/submit', async (req, res) => {
  const form = await loadForm(String(req.params.formId));
  await requireServer(form.server_id, uid(req));
  if (!form.target_channel_id) throw badRequest('Este formulário ainda não tem um canal para receber as respostas');
  rateLimit(`form:${uid(req)}`, 10, 60_000, 'Devagar! Você está enviando formulários rápido demais.');
  const { values } = z.object({ values: z.record(z.string(), z.unknown()) }).parse(req.body);
  const answers: { label: string; type: string; value: unknown }[] = [];
  for (const f of form.fields as Field[]) {
    const value = cleanValue({ ...f, options: f.options ?? [] }, values[f.id]);
    if (value !== null) answers.push({ label: f.label, type: f.type, value });
  }
  const channel = await getChannel(form.target_channel_id);
  const data = { type: 'form_card', formId: form.id, formName: form.name, status: 'open', fields: answers, statusBy: null, statusAt: null };
  const m = await one<{ id: string; created_at: string }>(
    'INSERT INTO messages (channel_id, author_id, content, data) VALUES ($1, $2, $3, $4::jsonb) RETURNING id, created_at',
    [channel.id, uid(req), form.name, JSON.stringify(data)]);
  await query('UPDATE channels SET last_message_at = $2 WHERE id = $1', [channel.id, m!.created_at]);
  await emitToChannel(channel, 'message:create', await loadMessage(m!.id, uid(req)));
  res.status(201).json({ ok: true });
});

/** Marks a submitted card as in progress, resolved or open again (people who manage messages in that channel). */
formsRouter.post('/channels/:channelId/messages/:messageId/status', async (req, res) => {
  const { channel } = await requireChannel(String(req.params.channelId), uid(req), P.MANAGE_MESSAGES);
  const { status } = z.object({ status: z.enum(['open', 'progress', 'done']) }).parse(req.body);
  const message = await one('SELECT * FROM messages WHERE id = $1 AND channel_id = $2', [req.params.messageId, channel.id]);
  if (!message || message.data?.type !== 'form_card') throw notFound('Pedido não encontrado');
  const who = await getPublicUser(uid(req));
  const data = { ...message.data, status, statusBy: status === 'open' ? null : { id: uid(req), name: who?.displayName ?? '' }, statusAt: status === 'open' ? null : new Date().toISOString() };
  await query('UPDATE messages SET data = $2::jsonb WHERE id = $1', [message.id, JSON.stringify(data)]);
  const updated = await loadMessage(message.id, uid(req));
  await emitToChannel(channel, 'message:update', updated);
  if (status !== 'open' && message.author_id !== uid(req)) {
    emitToUser(message.author_id, 'form:status', { formName: data.formName, status, byName: who?.displayName ?? '' });
  }
  res.json(updated);
});
