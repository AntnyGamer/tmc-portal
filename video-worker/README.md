# Private video streaming for TMC Portal

This Cloudflare Worker streams private Google Drive videos to signed-in portal members.
It never sends Google OAuth credentials or Drive access tokens to a member's browser.
It uses per-file tickets and checks the portal session on every new stream/range request.

## Deployment

1. Sign in to the Cloudflare account that will host the Worker.
2. From `video-worker`, run `npx wrangler secret put VIDEO_WORKER_SHARED_SECRET` with
   a long random value (at least 32 characters).
3. Deploy using `npx wrangler deploy`.
4. In Render, set `VIDEO_WORKER_ORIGIN` to the Worker's HTTPS origin,
   such as `https://tmc-private-video.<your-subdomain>.workers.dev`.
5. Set `VIDEO_WORKER_SHARED_SECRET` on Render to the same random secret.
6. Deploy the Render portal.

Keep the existing Google Drive credentials on Render only.
Upload large MP4/WebM/MOV files via the TMC-owned Google Drive account,
into the already configured Shared or Admin-only resources folder.

## Security and limitations

- Do not enable public Google Drive sharing.
- Never commit the shared secret or OAuth credentials.
- Each ticket expires after four hours and is also invalidated by ending the
  original portal session, changing the account credentials, or disabling access.
- A copied signed URL can potentially be reused while the original session
  remains active by someone imitating the original browser; this is not DRM.
- Video file bytes bypass Render, but authorization requests still hit Render.
- The Worker honors single HTTP byte ranges and sends bounded chunks for playback.
- Existing provider quotas still apply. No unlimited free allowance is guaranteed.
- Google Drive must support HTTP Range on the requested file; upstream redirects
  are intentionally not followed with private credentials.
- Portal uploads remain capped at 25 MB. Upload large videos through Google Drive
  as the TMC owner; watch and download them through the portal.
