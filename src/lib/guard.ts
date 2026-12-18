import { reportError } from './alerts';
import { audit } from './audit';

/** Process-wide safety net. A promise that fails with nobody handling it is logged and reported, and the process keeps
 * serving (Node 22 would otherwise exit, taking the site down). A thrown error nothing caught means the process may be in a
 * bad state, so it is logged, recorded in the audit log and the process exits; systemd starts it again within seconds. */
export function guardProcess(label: string) {
  process.on('unhandledRejection', (e) => {
    console.error(`[unhandled] ${label}:`, e);
    try { reportError(`${label}: unhandled error`, e); } catch { /* database not open yet */ }
  });
  process.on('uncaughtException', (e) => {
    console.error(`[crash] ${label}:`, e);
    try { audit(null, 'crash', label, String(e?.stack || e).slice(0, 1500)); reportError(`${label}: crashed and restarted`, e); } catch { /* database not open yet */ }
    process.exit(1);
  });
}
