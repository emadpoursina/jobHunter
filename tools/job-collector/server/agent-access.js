// Agent endpoint Host/Origin gate. The UI keeps Phase 2 rules (localhost /
// 127.0.0.1 only); this gate additionally allows `host.docker.internal` so
// Phase 6 does not redo host policy. The server bind stays 127.0.0.1.
export const AGENT_APPROVED_HOSTNAMES = new Set([
  'localhost',
  '127.0.0.1',
  'host.docker.internal',
]);

function normalizeOrigin(origin) {
  return String(origin ?? '').trim().replace(/\/+$/, '');
}

function hostnameAndPort(hostHeader) {
  const raw = String(hostHeader ?? '').trim();
  if (!raw) return { hostname: '', port: null };

  // IPv6 literals are not part of this phase; reject rather than guess.
  if (raw.startsWith('[')) return { hostname: raw, port: null };

  const lastColon = raw.lastIndexOf(':');
  if (lastColon === -1) return { hostname: raw.toLowerCase(), port: null };

  return {
    hostname: raw.slice(0, lastColon).toLowerCase(),
    port: Number(raw.slice(lastColon + 1)) || null,
  };
}

/** Origin must be http, on an approved hostname, and on the tracker port. */
export function isApprovedAgentOrigin(origin, expectedPort) {
  const normalized = normalizeOrigin(origin);
  if (!normalized) return false;

  let parsed;
  try {
    parsed = new URL(normalized);
  } catch {
    return false;
  }

  if (parsed.protocol !== 'http:') return false;
  if (!AGENT_APPROVED_HOSTNAMES.has(parsed.hostname)) return false;

  const originPort = Number(parsed.port || 80);
  return originPort === Number(expectedPort);
}

/**
 * Gate mounted only on `/api/agent`. Rejections carry `{ error, code }` and
 * no application payload.
 */
export function agentAccess(req, res, next) {
  const localPort = req.socket?.localPort ?? (Number(process.env.PORT) || 3061);
  const { hostname, port } = hostnameAndPort(req.headers.host);
  const expectedPort = port ?? localPort;

  if (!AGENT_APPROVED_HOSTNAMES.has(hostname)) {
    return res.status(403).json({
      error: 'Forbidden host',
      code: 'FORBIDDEN_HOST',
    });
  }

  const origin = req.headers.origin;
  if (origin && !isApprovedAgentOrigin(origin, expectedPort)) {
    return res.status(403).json({
      error: 'Forbidden origin',
      code: 'FORBIDDEN_ORIGIN',
    });
  }

  return next();
}

export default agentAccess;
