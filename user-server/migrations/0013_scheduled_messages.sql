-- Private messages the sender scheduled: held back from the recipient until this time (ms). NULL goes at once.
ALTER TABLE messages ADD COLUMN deliver_at INTEGER;
-- The sender's scheduled messages, counted when they schedule another.
CREATE INDEX messages_by_sender ON messages (sender, deliver_at);
