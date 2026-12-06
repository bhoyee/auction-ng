-- Support part 2b (2026-12-06): link cards, PDF attachments with image
-- thumbnails, editing or deleting your own staff message for five minutes,
-- and saved replies.

-- Cards store only what was linked ({type, ref}); prices and statuses are
-- built fresh for whoever is reading. Only staff messages can be edited or
-- deleted; a deleted message keeps no text (the audit log keeps the before).
ALTER TABLE support_messages
  ADD COLUMN edited_at timestamptz(3),
  ADD COLUMN deleted_at timestamptz(3),
  ADD COLUMN cards jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD CONSTRAINT support_messages_cards_shape
    CHECK (jsonb_typeof(cards) = 'array' AND jsonb_array_length(cards) <= 5),
  ADD CONSTRAINT support_messages_edit_staff
    CHECK ((edited_at IS NULL AND deleted_at IS NULL) OR kind = 'staff');

-- Images are re-encoded WebP with a small encrypted thumbnail; PDFs keep an
-- encrypted file name and are always downloaded.
ALTER TABLE support_attachments
  ADD COLUMN kind varchar(8) NOT NULL DEFAULT 'image'
    CHECK (kind IN ('image', 'pdf')),
  ADD COLUMN name_ciphertext bytea,
  ADD COLUMN thumb_ciphertext bytea,
  ADD CONSTRAINT support_attachments_kind_fields
    CHECK (kind = 'image' OR (name_ciphertext IS NOT NULL AND thumb_ciphertext IS NULL)),
  -- Stored images stay small (re-encoded); a PDF may be up to 5 MB.
  DROP CONSTRAINT support_attachments_bytes_check,
  ADD CONSTRAINT support_attachments_bytes_check
    CHECK (bytes > 0 AND bytes <= CASE WHEN kind = 'pdf' THEN 5242880 ELSE 220000 END);

-- Saved replies: personal (owner_id set) or shared with the team (owner_id
-- null, managed by support leads). Bodies are templates with placeholders
-- such as {first_name}; they hold no buyer data.
CREATE TABLE support_saved_replies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  title varchar(80) NOT NULL CHECK (btrim(title) <> ''),
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 4000),
  category_key varchar(24) REFERENCES support_categories(key) ON DELETE RESTRICT ON UPDATE RESTRICT,
  created_by_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  updated_by_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  version integer NOT NULL DEFAULT 0 CHECK (version >= 0),
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  archived_at timestamptz(3)
);
-- One live title per owner (and one per title among shared replies).
CREATE UNIQUE INDEX support_saved_replies_title_key
  ON support_saved_replies (COALESCE(owner_id, '00000000-0000-0000-0000-000000000000'::uuid), lower(title))
  WHERE archived_at IS NULL;
CREATE INDEX support_saved_replies_list_idx
  ON support_saved_replies (owner_id, archived_at, title, id);
