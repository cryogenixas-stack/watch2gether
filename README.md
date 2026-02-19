# Watch2Gether (Expo)

## What works on web
- Room flow: create, join, leave (max 2 users)
- Chat in room
- MP4 playback
- Host/guest playback sync via Firestore

## Voice/Camera on web
- Agora is disabled on web by platform files.
- On web UI shows: `Voice/Camera available only in native build`.

## Local start
```bash
npm install
npx expo start --web
```

## Web build (static export)
```bash
npx expo export --platform web
```

Exported files are generated to `dist/`.

## PWA notes (iPhone)
- Requires HTTPS in production.
- Open in Safari, then: `Share -> Add to Home Screen`.
- App includes an in-app iOS web hint with this instruction.

## Deploy to Vercel
1. Push repository to GitHub.
2. Import project in Vercel.
3. Build command: `npx expo export --platform web`
4. Output directory: `dist`
5. Deploy.

## Deploy to Netlify
1. Push repository to GitHub.
2. Create site from Git.
3. Build command: `npx expo export --platform web`
4. Publish directory: `dist`
5. Deploy.
