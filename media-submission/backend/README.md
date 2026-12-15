# RuMLeEx Media Submission — backend

This backend is designed for the GitHub Pages upload page. It keeps Google OAuth credentials on the server, validates signed invitation links, creates category/guest folders in the owner's Google Drive, and starts Drive resumable upload sessions.

## Important deployment boundary

GitHub Pages is static hosting. Never put Google client secrets, refresh tokens, signing secrets, or admin keys in the website repository or browser JavaScript. Deploy this backend to Cloud Run and store secrets as Cloud Run environment secrets. The upload page sends video bytes to a Google Drive resumable session URL; the backend does not proxy multi-gigabyte files.

The page currently has its API URL blank in \`media-submission/config.js\`. Set it only after deploying and testing the backend.

## Required Google setup

1. Create/select a Google Cloud project and enable the Google Drive API.
2. Configure an OAuth consent screen and OAuth client for a web application.
3. Authorize the RuMLeEx owner's Google account with the Drive scope \`https://www.googleapis.com/auth/drive\`, then obtain a refresh token. Keep the client secret and refresh token private.
4. Create a folder in the owner's Drive named \`RuMLeEx Media Submissions\`; copy its folder ID from the Drive URL.
5. Deploy this folder to Cloud Run. Set the environment variables below through Secret Manager / Cloud Run secrets, not GitHub.

## Environment variables

- \`GOOGLE_CLIENT_ID\`
- \`GOOGLE_CLIENT_SECRET\` (secret)
- \`GOOGLE_REFRESH_TOKEN\` (secret)
- \`INVITE_SIGNING_SECRET\` (secret; generate at least 32 random bytes)
- \`ADMIN_KEY\` (secret; generate a different value of at least 32 random bytes)
- \`DRIVE_ROOT_FOLDER_ID\` (folder ID of RuMLeEx Media Submissions)
- \`SITE_URL\` (for example \`https://rumleex.github.io/RuMLeEx-Website\`)
- \`ALLOWED_ORIGINS\` (exact origin only, for example \`https://rumleex.github.io\`; do not add a path or trailing slash)

The service rejects browser API requests unless the request Origin exactly matches \`ALLOWED_ORIGINS\`. If this variable is empty or incorrect, browser validation and uploads will fail closed. Do not use a wildcard origin.

## Create a contributor invitation

Send an authenticated POST request to \`/api/admin/invite\` with header \`x-admin-key: YOUR_ADMIN_KEY\` and JSON body, for example:

\`\`\`json
{"guest":"ABC Boxing Academy","category":"SAFAR","days":14}
\`\`\`

Allowed categories: \`SAFAR\`, \`PATHSHALA\`, \`TRAVEL_EXPLORATION\`, \`COMMUNITY\`.

The response contains a unique invitation URL. Send that URL to the contributor through WhatsApp. The invite expires after the selected number of days (1–30). Treat invitation URLs as passwords: anyone who receives or forwards a link can use it until expiry.

## Before inviting real contributors

- Set \`RUMLEEX_UPLOAD_API\` in \`media-submission/config.js\` to the deployed HTTPS Cloud Run URL.
- Test validation and uploads from the real GitHub Pages origin.
- Test with small video files first, then test a large file and an interrupted mobile connection.
- Verify browser CORS behavior for Drive resumable session PUT requests in the target browsers. Do not announce the 2 GB limit as production-ready until this test passes.
- Confirm the resulting Drive folder structure and permissions.
- Review Google's current quotas, Cloud Run pricing, and the user's Drive storage before launch.

## Current safeguards and limitations

- Invite tokens are HMAC-signed, category-scoped, validated and time-limited; signing secrets shorter than 32 bytes are rejected.
- Browser API routes enforce the exact configured website origin.
- Upload-session requests are throttled to 20 per invitation per 15-minute window per running instance.
- Upload request bodies are limited to 32 KB; file size is capped at 2 GB and the browser-provided MIME type must be a video type.
- Response headers disable MIME sniffing and framing, limit browser permissions, and prevent caching of API responses.
- Google Drive credentials remain server-side; upstream errors are logged server-side and generic errors are returned to contributors.
- Contributors cannot list or download other submissions through this API.
- The in-memory rate limiter is best-effort and resets when a Cloud Run instance restarts. Use a shared rate limiter (for example Redis/Memorystore) before scaling to multiple instances or high traffic.
- The service does not inspect the actual file bytes, scan for malware, revoke an issued invite, or provide an admin dashboard. A browser-supplied MIME type is not proof of file content.
- A failed upload can require retrying the file. No public sharing link is created; keep the Drive destination folder private.
