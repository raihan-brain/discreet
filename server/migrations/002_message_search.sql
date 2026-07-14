-- Full-text search over message content. 'simple' config: no language stemming,
-- predictable matching for a multilingual family chat.
create index messages_content_fts_idx
  on messages using gin (to_tsvector('simple', content));
