-- ============================================================================
-- SCAN PRO — Normalized PostgreSQL Schema (Neon PostgreSQL Compatible)
-- Tagline: "Scan. Store. Secure. Access Anywhere."
-- Dedicated schema `scanpro` isolates SCAN PRO tables from any existing tables in `public`.
-- ============================================================================

CREATE SCHEMA IF NOT EXISTS scanpro;

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- Automatic updated_at trigger function
CREATE OR REPLACE FUNCTION scanpro.set_updated_at()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = NOW();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- ============================================================================
-- 1. scanpro.users
-- ============================================================================
CREATE TABLE IF NOT EXISTS scanpro.users (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    firebase_uid TEXT NOT NULL UNIQUE,
    email TEXT NOT NULL,
    full_name TEXT NOT NULL DEFAULT '',
    photo_url TEXT,
    auth_provider TEXT NOT NULL DEFAULT 'password',
    storage_quota_bytes BIGINT NOT NULL DEFAULT 5368709120, -- 5 GB default quota
    notifications_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    theme_preference TEXT NOT NULL DEFAULT 'light' CHECK (theme_preference IN ('light', 'dark')),
    gemini_api_key_enc TEXT,
    last_login_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted_at TIMESTAMPTZ
);

ALTER TABLE scanpro.users ADD COLUMN IF NOT EXISTS gemini_api_key_enc TEXT;

CREATE INDEX IF NOT EXISTS idx_users_firebase_uid ON scanpro.users(firebase_uid);
CREATE INDEX IF NOT EXISTS idx_users_email ON scanpro.users(LOWER(email));

DROP TRIGGER IF EXISTS trg_users_updated_at ON scanpro.users;
CREATE TRIGGER trg_users_updated_at
    BEFORE UPDATE ON scanpro.users
    FOR EACH ROW EXECUTE FUNCTION scanpro.set_updated_at();

-- ============================================================================
-- 2. scanpro.folders
-- ============================================================================
CREATE TABLE IF NOT EXISTS scanpro.folders (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES scanpro.users(id) ON DELETE CASCADE,
    firebase_uid TEXT NOT NULL REFERENCES scanpro.users(firebase_uid) ON DELETE CASCADE,
    parent_id UUID REFERENCES scanpro.folders(id) ON DELETE SET NULL,
    name TEXT NOT NULL,
    color TEXT NOT NULL DEFAULT '#1D4ED8',
    icon TEXT NOT NULL DEFAULT 'folder',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted_at TIMESTAMPTZ
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_folders_user_parent_name
    ON scanpro.folders (
        firebase_uid,
        COALESCE(parent_id, '00000000-0000-0000-0000-000000000000'::uuid),
        LOWER(name)
    )
    WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_folders_user_active
    ON scanpro.folders(firebase_uid, deleted_at);

DROP TRIGGER IF EXISTS trg_folders_updated_at ON scanpro.folders;
CREATE TRIGGER trg_folders_updated_at
    BEFORE UPDATE ON scanpro.folders
    FOR EACH ROW EXECUTE FUNCTION scanpro.set_updated_at();

-- ============================================================================
-- 3. scanpro.documents
-- ============================================================================
CREATE TABLE IF NOT EXISTS scanpro.documents (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES scanpro.users(id) ON DELETE CASCADE,
    firebase_uid TEXT NOT NULL REFERENCES scanpro.users(firebase_uid) ON DELETE CASCADE,
    folder_id UUID REFERENCES scanpro.folders(id) ON DELETE SET NULL,
    title TEXT NOT NULL,
    original_filename TEXT NOT NULL,
    file_type TEXT NOT NULL CHECK (file_type IN ('pdf', 'jpg', 'jpeg', 'png')),
    mime_type TEXT NOT NULL,
    file_size BIGINT NOT NULL CHECK (file_size >= 0),
    page_count INTEGER NOT NULL DEFAULT 1 CHECK (page_count >= 1),
    storage_provider TEXT NOT NULL DEFAULT 'vercel-blob',
    storage_key TEXT NOT NULL,
    storage_url TEXT NOT NULL,
    thumbnail_data TEXT,
    file_hash TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'Other' CHECK (
        category IN (
            'Personal',
            'Education',
            'Banking',
            'Government',
            'Medical',
            'Certificates',
            'Bills and Receipts',
            'Office',
            'Other'
        )
    ),
    extracted_text TEXT NOT NULL DEFAULT '',
    ai_summary TEXT,
    ai_suggested_name TEXT,
    ai_suggested_category TEXT,
    detected_expiry_date DATE,
    is_encrypted BOOLEAN NOT NULL DEFAULT FALSE,
    is_scanned BOOLEAN NOT NULL DEFAULT FALSE,
    last_opened_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_documents_user_active
    ON scanpro.documents(firebase_uid, deleted_at, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_documents_folder
    ON scanpro.documents(firebase_uid, folder_id) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_documents_category
    ON scanpro.documents(firebase_uid, category) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_documents_hash
    ON scanpro.documents(firebase_uid, file_hash) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_documents_last_opened
    ON scanpro.documents(firebase_uid, last_opened_at DESC NULLS LAST) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_documents_expiry
    ON scanpro.documents(firebase_uid, detected_expiry_date) WHERE deleted_at IS NULL AND detected_expiry_date IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_documents_fts
    ON scanpro.documents USING GIN (
        to_tsvector('english', COALESCE(title, '') || ' ' || COALESCE(extracted_text, '') || ' ' || COALESCE(ai_summary, ''))
    );

DROP TRIGGER IF EXISTS trg_documents_updated_at ON scanpro.documents;
CREATE TRIGGER trg_documents_updated_at
    BEFORE UPDATE ON scanpro.documents
    FOR EACH ROW EXECUTE FUNCTION scanpro.set_updated_at();

-- ============================================================================
-- 4. scanpro.document_pages
-- ============================================================================
CREATE TABLE IF NOT EXISTS scanpro.document_pages (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    document_id UUID NOT NULL REFERENCES scanpro.documents(id) ON DELETE CASCADE,
    firebase_uid TEXT NOT NULL REFERENCES scanpro.users(firebase_uid) ON DELETE CASCADE,
    page_number INTEGER NOT NULL CHECK (page_number >= 1),
    rotation_degrees INTEGER NOT NULL DEFAULT 0 CHECK (rotation_degrees IN (0, 90, 180, 270)),
    filter_applied TEXT NOT NULL DEFAULT 'original',
    ocr_text TEXT NOT NULL DEFAULT '',
    width INTEGER,
    height INTEGER,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted_at TIMESTAMPTZ,
    UNIQUE (document_id, page_number)
);

CREATE INDEX IF NOT EXISTS idx_document_pages_doc
    ON scanpro.document_pages(document_id, page_number) WHERE deleted_at IS NULL;

DROP TRIGGER IF EXISTS trg_document_pages_updated_at ON scanpro.document_pages;
CREATE TRIGGER trg_document_pages_updated_at
    BEFORE UPDATE ON scanpro.document_pages
    FOR EACH ROW EXECUTE FUNCTION scanpro.set_updated_at();

-- ============================================================================
-- 5. scanpro.favourites
-- ============================================================================
CREATE TABLE IF NOT EXISTS scanpro.favourites (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES scanpro.users(id) ON DELETE CASCADE,
    firebase_uid TEXT NOT NULL REFERENCES scanpro.users(firebase_uid) ON DELETE CASCADE,
    document_id UUID NOT NULL REFERENCES scanpro.documents(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (firebase_uid, document_id)
);

CREATE INDEX IF NOT EXISTS idx_favourites_user
    ON scanpro.favourites(firebase_uid, created_at DESC);

DROP TRIGGER IF EXISTS trg_favourites_updated_at ON scanpro.favourites;
CREATE TRIGGER trg_favourites_updated_at
    BEFORE UPDATE ON scanpro.favourites
    FOR EACH ROW EXECUTE FUNCTION scanpro.set_updated_at();

-- ============================================================================
-- 6. scanpro.document_tags
-- ============================================================================
CREATE TABLE IF NOT EXISTS scanpro.document_tags (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    document_id UUID NOT NULL REFERENCES scanpro.documents(id) ON DELETE CASCADE,
    firebase_uid TEXT NOT NULL REFERENCES scanpro.users(firebase_uid) ON DELETE CASCADE,
    tag TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_document_tags_doc_tag
    ON scanpro.document_tags(document_id, LOWER(tag));
CREATE INDEX IF NOT EXISTS idx_document_tags_user_tag
    ON scanpro.document_tags(firebase_uid, LOWER(tag));

DROP TRIGGER IF EXISTS trg_document_tags_updated_at ON scanpro.document_tags;
CREATE TRIGGER trg_document_tags_updated_at
    BEFORE UPDATE ON scanpro.document_tags
    FOR EACH ROW EXECUTE FUNCTION scanpro.set_updated_at();

-- ============================================================================
-- 7. scanpro.reminders
-- ============================================================================
CREATE TABLE IF NOT EXISTS scanpro.reminders (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES scanpro.users(id) ON DELETE CASCADE,
    firebase_uid TEXT NOT NULL REFERENCES scanpro.users(firebase_uid) ON DELETE CASCADE,
    document_id UUID REFERENCES scanpro.documents(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    notes TEXT NOT NULL DEFAULT '',
    reminder_type TEXT NOT NULL DEFAULT 'expiry' CHECK (reminder_type IN ('expiry', 'custom')),
    remind_at TIMESTAMPTZ NOT NULL,
    expiry_date DATE,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'completed', 'dismissed')),
    notify_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    notified_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_reminders_user_upcoming
    ON scanpro.reminders(firebase_uid, remind_at ASC) WHERE deleted_at IS NULL;

DROP TRIGGER IF EXISTS trg_reminders_updated_at ON scanpro.reminders;
CREATE TRIGGER trg_reminders_updated_at
    BEFORE UPDATE ON scanpro.reminders
    FOR EACH ROW EXECUTE FUNCTION scanpro.set_updated_at();

-- ============================================================================
-- 8. scanpro.scan_history
-- ============================================================================
CREATE TABLE IF NOT EXISTS scanpro.scan_history (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES scanpro.users(id) ON DELETE CASCADE,
    firebase_uid TEXT NOT NULL REFERENCES scanpro.users(firebase_uid) ON DELETE CASCADE,
    document_id UUID REFERENCES scanpro.documents(id) ON DELETE SET NULL,
    pages_scanned INTEGER NOT NULL DEFAULT 1,
    filter_used TEXT NOT NULL DEFAULT 'original',
    ocr_performed BOOLEAN NOT NULL DEFAULT FALSE,
    output_format TEXT NOT NULL DEFAULT 'pdf' CHECK (output_format IN ('pdf', 'jpg', 'png')),
    source TEXT NOT NULL DEFAULT 'camera' CHECK (source IN ('camera', 'upload', 'offline-sync')),
    device_info TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_scan_history_user
    ON scanpro.scan_history(firebase_uid, created_at DESC);

DROP TRIGGER IF EXISTS trg_scan_history_updated_at ON scanpro.scan_history;
CREATE TRIGGER trg_scan_history_updated_at
    BEFORE UPDATE ON scanpro.scan_history
    FOR EACH ROW EXECUTE FUNCTION scanpro.set_updated_at();

-- ============================================================================
-- 9. scanpro.document_activity
-- ============================================================================
CREATE TABLE IF NOT EXISTS scanpro.document_activity (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES scanpro.users(id) ON DELETE CASCADE,
    firebase_uid TEXT NOT NULL REFERENCES scanpro.users(firebase_uid) ON DELETE CASCADE,
    document_id UUID REFERENCES scanpro.documents(id) ON DELETE SET NULL,
    action TEXT NOT NULL CHECK (
        action IN (
            'upload', 'scan', 'view', 'download', 'rename', 'move', 'copy',
            'delete', 'restore', 'permanent_delete', 'favourite', 'unfavourite',
            'tag_update', 'pdf_edit', 'ocr', 'ai_analyze', 'share'
        )
    ),
    details JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_document_activity_user
    ON scanpro.document_activity(firebase_uid, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_document_activity_doc
    ON scanpro.document_activity(document_id, created_at DESC);

DROP TRIGGER IF EXISTS trg_document_activity_updated_at ON scanpro.document_activity;
CREATE TRIGGER trg_document_activity_updated_at
    BEFORE UPDATE ON scanpro.document_activity
    FOR EACH ROW EXECUTE FUNCTION scanpro.set_updated_at();
