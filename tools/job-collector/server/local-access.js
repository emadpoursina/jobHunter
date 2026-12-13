// Loopback-only Host/Origin gate. Phase 2 access control is bind + this check;
// there is no login, agent token, or host.docker.internal exception.
const APPROVED_HOSTNAMES = new Set(['localhost', '127.0.0.1']);

// Vite serves the dev UI on its own port, so writes from `bun run dev` carry a
// different loopback Origin than the API port. Production stays same-port only.
const DEV_DEFAULT_ORIGINS = ['http://127.0.0.1:5173', 'http://localhost:5173'];

function normalizeOrigin(origin) {
  return String(origin ?? '').trim().replace(/\/+$/, '');
}

export function devOrigins(env = process.env) {
  const configured = String(env.JOBHUNTER_DEV_ORIGINS ?? '').trim();
  if (configured) {
    return configured.split(',').map(normalizeOrigin).filter(Boolean);
  }
  if (String(env.NODE_ENV ?? '').toLowerCase() === 'production') return [];
  return DEV_DEFAULT_ORIGINS;
}

function hostnameAndPort(hostHeader, localPort) {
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

export function isApprovedOrigin(origin, expectedPort, env = process.env) {
  const normalized = normalizeOrigin(origin);
  if (!normalized) return false;

  let parsed;
  try {
    parsed = new URL(normalized);
  } catch {
    return false;
  }

  if (parsed.protocol !== 'http:') return false;
  if (!APPROVED_HOSTNAMES.has(parsed.hostname)) return false;

  if (devOrigins(env).includes(normalized)) return true;

  const originPort = Number(parsed.port || 80);
  return originPort === Number(expectedPort);
}

export function localAccess(req, res, next) {
  const localPort = req.socket?.localPort ?? (Number(process.env.PORT) || 3061);
  const { hostname, port } = hostnameAndPort(req.headers.host, localPort);
  const expectedPort = port ?? localPort;

  if (!APPROVED_HOSTNAMES.has(hostname)) {
    return res.status(403).json({
      error: 'Forbidden host',
      code: 'FORBIDDEN_HOST',
    });
  }

  const origin = req.headers.origin;
  if (origin && !isApprovedOrigin(origin, expectedPort)) {
    return res.status(403).json({
      error: 'Forbidden origin',
      code: 'FORBIDDEN_ORIGIN',
    });
  }

  return next();
}

export default localAccess;
