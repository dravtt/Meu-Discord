-- Forms: an admin builds a form, posts a button in a channel; submissions arrive as cards in a target channel.
CREATE TABLE forms (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  server_id uuid NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  button_label text NOT NULL DEFAULT 'Preencher',
  fields jsonb NOT NULL DEFAULT '[]',
  target_channel_id uuid REFERENCES channels(id) ON DELETE SET NULL,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX forms_server_idx ON forms(server_id);
-- Structured content of a message (form button or form card). null for normal messages.
ALTER TABLE messages ADD COLUMN data jsonb;
