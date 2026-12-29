// `wrangler deploy` recreates routes as fail closed and has no setting for it.

const API = 'https://api.cloudflare.com/client/v4';

export async function failOpen({ name, routes }, token) {
  if (!token) throw new Error('CLOUDFLARE_API_TOKEN is not set');

  async function call(path, init = {}) {
    const response = await fetch(`${API}${path}`, {
      ...init,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    });
    const { success, result, errors } = await response.json();
    if (!success) throw new Error(`${path}: ${errors.map((error) => error.message).join(', ')}`);
    return result;
  }

  // One refusal must not leave the other routes fail closed: try them all, then report.
  const failed = [];
  const attempt = async (what, run) => {
    try { await run(); } catch (error) { failed.push(`${what}: ${error.message}`); }
  };

  for (const zone of new Set(routes.map((route) => route.zone_name))) {
    await attempt(zone, async () => {
      const [found] = await call(`/zones?name=${zone}`);
      if (!found) throw new Error('the token does not see this zone');
      const deployed = await call(`/zones/${found.id}/workers/routes`);

      for (const { pattern } of routes.filter((route) => route.zone_name === zone)) {
        await attempt(pattern, async () => {
          const route = deployed.find((candidate) => candidate.pattern === pattern && candidate.script === name);
          if (!route) throw new Error('the route is not deployed');
          const updated = await call(`/zones/${found.id}/workers/routes/${route.id}`, {
            method: 'PUT',
            body: JSON.stringify({ pattern, script: name, request_limit_fail_open: true }),
          });
          if (updated.request_limit_fail_open !== true) throw new Error('the route is still fail closed');
          console.log(`fail open: ${pattern}`);
        });
      }
    });
  }
  if (failed.length) throw new Error(`Not switched to fail open:\n${failed.join('\n')}\nThe deploy can be run again.`);
}
