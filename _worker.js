const SUPABASE_URL = 'https://hmqeukhqwuujrkwnhxdp.supabase.co';
const CLOUDFLARE_ACCOUNT_ID = '9b401c999067505638eadc9e92ab9fd4';
const DEFAULT_APP_ORIGIN = 'https://kantor-rio-els-ai.pages.dev';

function isAllowedOrigin(request, origin) {
  if (!origin) return true;
  return origin === new URL(request.url).origin || origin === DEFAULT_APP_ORIGIN;
}

function json(body, status, origin = null) {
  const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
  if (origin) {
    headers['Access-Control-Allow-Origin'] = origin;
    headers['Access-Control-Allow-Headers'] = 'authorization, apikey, content-type';
    headers['Access-Control-Allow-Methods'] = 'POST, OPTIONS';
    headers['Vary'] = 'Origin';
  }
  return new Response(JSON.stringify(body), { status, headers });
}

async function readLynkProducts(request, env) {
  const origin = request.headers.get('Origin');
  if (request.method === 'OPTIONS') {
    return isAllowedOrigin(request, origin) ? new Response(null, { status: 204, headers: {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Headers': 'authorization, apikey, content-type',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Max-Age': '600',
      'Vary': 'Origin',
    } }) : json({ error: 'Origin tidak diizinkan.' }, 403);
  }
  // Browser calls must originate from the production site. Server-to-server
  // calls have no Origin header and are still protected by Supabase auth below.
  if (!isAllowedOrigin(request, origin)) return json({ error: 'Origin tidak diizinkan.' }, 403);
  if (request.method !== 'POST') return json({ error: 'Metode tidak diizinkan.' }, 405, origin);
  if (!env.LYNK_API_KEY) return json({ error: 'Secret Lynk API belum tersedia di server.' }, 503, origin);

  const authorization = request.headers.get('Authorization');
  const publishableKey = request.headers.get('apikey');
  if (!authorization?.startsWith('Bearer ') || !publishableKey) {
    return json({ error: 'Silakan login kembali.' }, 401, origin);
  }

  let input;
  try { input = await request.json(); } catch { return json({ error: 'Permintaan tidak valid.' }, 400, origin); }
  const companyId = typeof input?.companyId === 'string' ? input.companyId : '';
  if (!/^[0-9a-f-]{36}$/i.test(companyId)) return json({ error: 'ID kantor tidak valid.' }, 400, origin);

  const authHeaders = { Authorization: authorization, apikey: publishableKey };
  let userResponse;
  try {
    userResponse = await fetch(`${SUPABASE_URL}/auth/v1/user`, { headers: authHeaders, cache: 'no-store' });
  } catch {
    return json({ error: 'Tidak dapat memeriksa sesi kantor saat ini.' }, 502, origin);
  }
  if (!userResponse.ok) return json({ error: 'Sesi login tidak valid. Silakan login kembali.' }, 401, origin);
  const user = await userResponse.json();
  if (!user?.id) return json({ error: 'Sesi login tidak valid.' }, 401, origin);

  const membershipUrl = new URL(`${SUPABASE_URL}/rest/v1/company_members`);
  membershipUrl.searchParams.set('select', 'role');
  membershipUrl.searchParams.set('company_id', `eq.${companyId}`);
  membershipUrl.searchParams.set('user_id', `eq.${user.id}`);
  membershipUrl.searchParams.set('active', 'eq.true');
  let membershipResponse;
  try {
    membershipResponse = await fetch(membershipUrl, { headers: authHeaders, cache: 'no-store' });
  } catch {
    return json({ error: 'Tidak dapat memeriksa akses kantor saat ini.' }, 502, origin);
  }
  if (!membershipResponse.ok) return json({ error: 'Akses kantor tidak dapat diverifikasi.' }, 403, origin);
  const memberships = await membershipResponse.json();
  if (!Array.isArray(memberships) || !memberships.some(item => ['owner', 'manager'].includes(item.role))) {
    return json({ error: 'Akses owner atau manajer diperlukan.' }, 403, origin);
  }

  const blocks = [];
  let cursor = null;
  for (let page = 0; page < 100; page++) {
    const apiUrl = new URL('https://api.lynk.id/v1/blocks');
    apiUrl.searchParams.set('limit', '100');
    if (cursor) apiUrl.searchParams.set('cursor', cursor);
    let lynkResponse;
    try {
      lynkResponse = await fetch(apiUrl, {
        headers: { Authorization: `Bearer ${env.LYNK_API_KEY}`, Accept: 'application/json' },
        cache: 'no-store',
      });
    } catch {
      return json({ error: 'Tidak dapat menghubungi Lynk.id saat ini.' }, 502, origin);
    }
    const payload = await lynkResponse.json().catch(() => null);
    if (!lynkResponse.ok || payload?.status !== 'success' || !Array.isArray(payload?.data?.items)) {
      return json({
        error: 'Lynk belum mengembalikan katalog produk.',
        code: payload?.code || `LYNK_HTTP_${lynkResponse.status}`,
        requestId: payload?.request_id || null,
      }, lynkResponse.status >= 400 && lynkResponse.status < 600 ? lynkResponse.status : 502, origin);
    }
    blocks.push(...payload.data.items);
    cursor = payload.data.next_cursor || null;
    if (!cursor) break;
    if (page === 99) return json({ error: 'Katalog Lynk terlalu besar untuk dimuat sekaligus.' }, 502, origin);
  }

  const products = blocks
    .filter(block => block?.type !== 'support' && typeof block?.block_id === 'string' && typeof block?.name === 'string')
    .map(block => {
      const safeUrl = value => {
        if (typeof value !== 'string') return null;
        try {
          const parsed = new URL(value);
          return parsed.protocol === 'https:' && (parsed.hostname === 'lynk.id' || parsed.hostname.endsWith('.lynk.id')) ? parsed.toString().slice(0, 1000) : null;
        } catch { return null; }
      };
      return {
        block_id: block.block_id.slice(0, 120),
        type: typeof block.type === 'string' ? block.type.slice(0, 80) : null,
        name: block.name.trim().slice(0, 200),
        price: typeof block.price === 'number' && Number.isFinite(block.price) ? block.price : null,
        original_price: typeof block.original_price === 'number' && Number.isFinite(block.original_price) ? block.original_price : null,
        currency: typeof block.currency === 'string' ? block.currency.slice(0, 8) : 'IDR',
        image_url: safeUrl(block.image_url),
        checkout_url: safeUrl(block.checkout_url),
      };
    });
  return json({ products, source: 'Lynk.id Open API', publishedOnly: true }, 200, origin);
}

async function authorizeCompany(request, companyId) {
  if (!/^[0-9a-f-]{36}$/i.test(companyId || '')) return { error: 'ID kantor tidak valid.', status: 400 };
  const authorization = request.headers.get('Authorization');
  const publishableKey = request.headers.get('apikey');
  if (!authorization?.startsWith('Bearer ') || !publishableKey) return { error: 'Silakan login kembali.', status: 401 };
  const headers = { Authorization: authorization, apikey: publishableKey };
  let response;
  try { response = await fetch(`${SUPABASE_URL}/auth/v1/user`, { headers, cache: 'no-store' }); }
  catch { return { error: 'Tidak dapat memeriksa sesi kantor.', status: 502 }; }
  if (!response.ok) return { error: 'Sesi login tidak valid.', status: 401 };
  const user = await response.json();
  if (!user?.id) return { error: 'Sesi login tidak valid.', status: 401 };
  const url = new URL(`${SUPABASE_URL}/rest/v1/company_members`);
  url.searchParams.set('select', 'role');
  url.searchParams.set('company_id', `eq.${companyId}`);
  url.searchParams.set('user_id', `eq.${user.id}`);
  url.searchParams.set('active', 'eq.true');
  try { response = await fetch(url, { headers, cache: 'no-store' }); }
  catch { return { error: 'Tidak dapat memeriksa akses kantor.', status: 502 }; }
  if (!response.ok) return { error: 'Akses kantor tidak dapat diverifikasi.', status: 403 };
  const memberships = await response.json();
  if (!Array.isArray(memberships) || !memberships.some(item => ['owner', 'manager'].includes(item.role))) {
    return { error: 'Akses owner atau manajer diperlukan.', status: 403 };
  }
  return { ok: true };
}

async function lynkBrowser(request, env) {
  const origin = request.headers.get('Origin');
  if (request.method === 'OPTIONS') return isAllowedOrigin(request, origin)
    ? new Response(null, { status: 204, headers: {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Headers': 'authorization, apikey, content-type',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Max-Age': '600', Vary: 'Origin',
    } }) : json({ error: 'Origin tidak diizinkan.' }, 403);
  if (!isAllowedOrigin(request, origin)) return json({ error: 'Origin tidak diizinkan.' }, 403);
  if (request.method !== 'POST') return json({ error: 'Metode tidak diizinkan.' }, 405, origin);
  if (!env.BROWSER_RUN_API_TOKEN) return json({ error: 'Token Browser Run belum dipasang.' }, 503, origin);
  let input;
  try { input = await request.json(); } catch { return json({ error: 'Permintaan tidak valid.' }, 400, origin); }
  const auth = await authorizeCompany(request, input?.companyId);
  if (!auth.ok) return json({ error: auth.error }, auth.status, origin);
  const action = input?.action;
  const base = `https://api.cloudflare.com/client/v4/accounts/${CLOUDFLARE_ACCOUNT_ID}/browser-run`;
  const headers = { Authorization: `Bearer ${env.BROWSER_RUN_API_TOKEN}`, 'Content-Type': 'application/json' };

  if (action === 'start') {
    let response;
    let sessionId;
    try {
      response = await fetch(`${base}/devtools/browser?keep_alive=1200000`, { method: 'POST', headers });
    } catch { return json({ error: 'Browser Lynk tidak dapat dimulai.' }, 502, origin); }
    const created = await response.json().catch(() => ({}));
    sessionId = created?.sessionId;
    if (!response.ok || !sessionId) return json({ error: created?.errors?.[0]?.message || 'Cloudflare Browser Run tidak dapat membuat sesi.' }, response.status || 502, origin);

    let targetResponse;
    try {
      const targetUrl = new URL(`${base}/devtools/browser/${sessionId}/json/new`);
      targetUrl.searchParams.set('url', 'https://lynk.id/admin/affiliate-add?fk_page_id=home');
      targetResponse = await fetch(targetUrl, { method: 'PUT', headers });
    } catch {
      await fetch(`${base}/devtools/browser/${sessionId}`, { method: 'DELETE', headers }).catch(() => {});
      return json({ error: 'Tab dashboard Lynk tidak dapat dibuka.' }, 502, origin);
    }
    const target = await targetResponse.json().catch(() => ({}));
    const targetId = target?.id;
    const liveViewUrl = target?.devtoolsFrontendUrl;
    if (!targetResponse.ok || !targetId || !liveViewUrl) {
      await fetch(`${base}/devtools/browser/${sessionId}`, { method: 'DELETE', headers }).catch(() => {});
      return json({ error: target?.errors?.[0]?.message || 'Cloudflare Browser Run tidak mengembalikan tab Lynk yang valid.' }, targetResponse.status || 502, origin);
    }
    return json({ sessionId, targetId, liveViewUrl, expiresAfterIdleMinutes: 20 }, 200, origin);
  }

  const sessionId = typeof input?.sessionId === 'string' ? input.sessionId : '';
  const targetId = typeof input?.targetId === 'string' ? input.targetId : '';
  if (!/^[0-9a-f-]{36}$/i.test(sessionId)) return json({ error: 'Sesi browser Lynk tidak valid.' }, 400, origin);
  if (action !== 'search_affiliates' && action !== 'add_affiliate') return json({ error: 'Aksi browser tidak diizinkan.' }, 400, origin);
  const query = typeof input?.query === 'string' ? input.query.trim().slice(0, 100) : '';
  const productUrl = typeof input?.productUrl === 'string' ? input.productUrl : '';
  if (action === 'add_affiliate') {
    try {
      const parsed = new URL(productUrl);
      if (parsed.protocol !== 'https:' || parsed.hostname !== 'lynk.id') return json({ error: 'Tautan produk Lynk tidak valid.' }, 400, origin);
    } catch { return json({ error: 'Tautan produk Lynk tidak valid.' }, 400, origin); }
  }

  const pageAction = action === 'search_affiliates'
    ? `await page.goto('https://lynk.id/admin/affiliate-add?fk_page_id=home', { waitUntil: 'domcontentloaded' });
       await page.locator('#search').waitFor({ state: 'visible', timeout: 15000 });
       ${query ? `await page.locator('#search').fill(${JSON.stringify(query)}); await page.locator('button[title="Search product"]').click(); await page.waitForTimeout(800);` : ''}
       return await page.evaluate(() => ({ title: document.title, url: location.href, text: (document.body.innerText || '').slice(0, 12000), products: Array.from(document.querySelectorAll('a[href]')).map(a => { try { const url = new URL(a.getAttribute('href'), location.href); return { name: (a.innerText || a.getAttribute('aria-label') || '').trim().slice(0, 240), url: url.href, details: (a.parentElement?.parentElement?.innerText || '').trim().slice(0, 700), host: url.hostname, path: url.pathname }; } catch { return null; } }).filter(x => x && x.host === 'lynk.id' && !x.path.startsWith('/admin/') && (x.name || x.details)).slice(0, 80)}));`
    : `await page.goto('https://lynk.id/admin/affiliate-add?fk_page_id=home', { waitUntil: 'domcontentloaded' });
       await page.locator('#search').waitFor({ state: 'visible', timeout: 15000 });
       ${query ? `await page.locator('#search').fill(${JSON.stringify(query)}); await page.locator('button[title="Search product"]').click(); await page.waitForTimeout(800);` : ''}
       const target = page.locator('a[href*=${JSON.stringify(new URL(productUrl).pathname)}]').first();
       if (await target.count() !== 1) return { ok: false, message: 'Produk tidak ditemukan di katalog afiliasi Lynk.' };
       const card = target.locator('xpath=ancestor::*[.//button[normalize-space(.)="Add"]][1]');
       const add = card.getByRole('button', { name: 'Add', exact: true });
       if (await add.count() !== 1) return { ok: false, message: 'Tombol Add tidak ditemukan; produk mungkin sudah ditambahkan.' };
       await add.click();
       await page.waitForTimeout(800);
       return { ok: true, name: (await target.innerText()).trim(), url: await target.getAttribute('href'), page: page.url(), status: (await card.innerText()).slice(0, 800) };`;

  let response;
  try {
    response = await fetch(`${base}/script/${sessionId}`, {
      method: 'POST', headers,
      body: JSON.stringify({ code: `async ({ page }) => { ${pageAction} }`, library: 'playwright', timeout: 60000, ...(targetId ? { targetId } : {}) }),
    });
  } catch { return json({ error: 'Tidak dapat menjalankan browser Lynk.' }, 502, origin); }
  const result = await response.json().catch(() => ({}));
  if (!response.ok || result?.success !== true) return json({ error: result?.error || result?.message || 'Browser Lynk gagal menjalankan tugas.' }, response.status || 502, origin);
  return json({ result: result.result }, 200, origin);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === '/api/lynk-products') return readLynkProducts(request, env);
    if (url.pathname === '/api/lynk-browser') return lynkBrowser(request, env);

    // Existing Lynk webhook route. Keep its response behavior unchanged.
    if (url.pathname === '/api/lynk-webhook') {
      if (request.method === 'GET' || request.method === 'POST') {
        try {
          if (request.method === 'POST') {
            const body = await request.json();
            console.log('Data dari Lynk.id:', body);
          } else {
            console.log('Test GET dari Lynk.id diterima');
          }
          return new Response(JSON.stringify({ status: 'ok', message: 'Webhook is ready' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        } catch {
          return new Response('Bad Request', { status: 400 });
        }
      }
    }

    return env.ASSETS.fetch(request);
  },
};
