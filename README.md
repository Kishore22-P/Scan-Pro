# SCAN PRO

> **"Scan. Store. Secure. Access Anywhere."**

SCAN PRO is a mobile-first, installable Progressive Web App (PWA) for intelligent document scanning, PDF editing, OCR text extraction, AI document intelligence, and secure cloud document management.

## Architecture & Tech Stack

- **Frontend:** HTML5, CSS3, Vanilla JavaScript (ES6+ Modules) — zero framework overhead.
- **Authentication:** Firebase Authentication (Google Sign-In & Email/Password with persistent `browserLocalPersistence`).
- **Backend API:** Vercel Serverless Functions (`/api/auth`, `/api/documents`, `/api/folders`, `/api/upload`, `/api/reminders`, `/api/analytics`, `/api/ai`) with cryptographic Firebase ID token verification (`firebase-admin` / `jose` JWKS).
- **Database:** Neon PostgreSQL (`database/schema.sql`) with UUID primary keys, strict `firebase_uid` isolation, parameterized queries, soft deletes, and full-text search indexes.
- **Object Storage:** Cloud object storage via Vercel Blob (`BLOB_READ_WRITE_TOKEN`) or Firebase Storage (`FIREBASE_SERVICE_ACCOUNT`) — binary files are never stored in PostgreSQL.
- **Document & AI Libraries:** OpenCV.js (edge detection & perspective warp), Tesseract.js (OCR), PDF.js (viewing), jsPDF (image-to-PDF & password encryption), pdf-lib (merge, split, rotate, reorder, delete), Chart.js (storage analytics), Gemini API (`@google/genai`).

## Database Setup (Neon PostgreSQL)

1. Create a database in [Neon](https://neon.tech).
2. Run [`database/schema.sql`](database/schema.sql) in the Neon SQL Editor or via `psql "$DATABASE_URL" -f database/schema.sql`.

## Environment Variables (Vercel)

Copy [`.env.example`](.env.example) and configure the following in **Vercel Project Settings -> Environment Variables**:

- `DATABASE_URL` — Neon PostgreSQL connection string (`?sslmode=require`).
- `FIREBASE_PROJECT_ID` — `scanpro-2f346`
- `BLOB_READ_WRITE_TOKEN` — Vercel Blob store token (recommended for document storage).
- `GEMINI_API_KEY` — Google Gemini API key (server-side only).
- `GEMINI_MODEL` — Optional, defaults to `gemini-2.5-flash`.
- `FIREBASE_SERVICE_ACCOUNT` — Optional JSON service account string (enables token revocation checks and Firebase Storage bucket support).

## Firebase Console Setup

1. Enable **Email/Password** and **Google** Sign-In providers in Firebase Authentication.
2. Add your Vercel deployment domain (e.g. `your-app.vercel.app`) to **Firebase Auth -> Settings -> Authorized domains**.

## Deployment on Vercel

```bash
npm install
npx vercel --prod
```

## Local Testing

```bash
npm test
```
