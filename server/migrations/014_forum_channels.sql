-- "Tópicos" channels (a forum): each topic is a thread of the channel.
ALTER TABLE channels DROP CONSTRAINT IF EXISTS channels_type_check;
ALTER TABLE channels ADD CONSTRAINT channels_type_check CHECK (type IN ('text', 'voice', 'category', 'dm', 'group_dm', 'thread', 'forum'));
