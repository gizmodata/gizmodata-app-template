// Container entry point.
//
// 1. Auth.js's base URL. GizmoData Cloud sets APP_URL (the app's public https URL); Auth.js builds its callback
//    URL from AUTH_URL, which must give exactly the registered redirect URI <APP_URL>/api/auth/callback/gizmodata.
//    It is set here, before Next.js starts, so every part of next-auth sees the same value.
// 2. The pod's root file system is read-only and only /tmp is writable, so Next.js's run-time cache directory
//    (.next/cache) is a symbolic link to /tmp/next-cache, made in the image (Dockerfile). /tmp is an empty volume
//    when the pod starts, so the link's target is created here.
import { mkdirSync } from 'node:fs';
import { authUrl } from '../lib/auth-settings.mjs';

const url = authUrl(process.env);
if (url) process.env.AUTH_URL = url;
mkdirSync('/tmp/next-cache', { recursive: true });
await import('../server.js');
