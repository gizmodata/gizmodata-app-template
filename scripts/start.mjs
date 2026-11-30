// Container entry point. The pod's root file system is read-only and only /tmp is writable, so Next.js's
// run-time cache directory (.next/cache) is a symbolic link to /tmp/next-cache, made in the image (Dockerfile).
// /tmp is an empty volume when the pod starts, so the link's target is created here, before the server starts.
import { mkdirSync } from 'node:fs';

mkdirSync('/tmp/next-cache', { recursive: true });
await import('../server.js');
