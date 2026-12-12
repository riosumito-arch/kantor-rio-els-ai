import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const json = (body: unknown, status = 200, origin: string | null = null) => new Response(JSON.stringify(body), {
  status,
  headers: {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    ...(origin ? {
      'access-control-allow-origin': origin,
      'access-control-allow-headers': 'authorization, apikey, content-type',
      'access-control-allow-methods': 'POST, OPTIONS',
      vary: 'Origin',
    } : {}),
  },
});

const redirect = (url: string) => new Response(null, { status: 303, headers: { location: url, 'cache-control': 'no-store' } });

function base64Url(bytes: Uint8Array) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function digest(value: string) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}

function encryptionKey() {
  const encoded = Deno.env.get('SOCIAL_TOKEN_ENCRYPTION_KEY');
  if (!encoded) throw new Error('SOCIAL_TOKEN_ENCRYPTION_KEY is not configured');
  const raw = Uint8Array.from(atob(encoded), char => char.charCodeAt(0));
  if (raw.length !== 32) throw new Error('SOCIAL_TOKEN_ENCRYPTION_KEY must decode to 32 bytes');
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

async function encryptToken(value: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await encryptionKey();
  const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await key, new TextEncoder().encode(value));
  return `v1.${base64Url(iv)}.${base64Url(new Uint8Array(encrypted))}`;
}

async function decryptToken(value: string) {
  const [version, ivText, cipherText] = value.split('.');
  if (version !== 'v1' || !ivText || !cipherText) throw new Error('Stored token format is invalid');
  const fromBase64Url = (text: string) => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - text.length % 4) % 4)), char => char.charCodeAt(0));
  const key = await encryptionKey();
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromBase64Url(ivText) }, await key, fromBase64Url(cipherText));
  return new TextDecoder().decode(plain);
}

function serviceDb() {
  const url = Deno.env.get('SUPABASE_URL');
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !key) throw new Error('Supabase service configuration is missing');
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

async function authorize(req: Request, companyId: string) {
  const url = Deno.env.get('SUPABASE_URL');
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
  const authorization = req.headers.get('authorization');
  if (!url || !anonKey || !authorization?.startsWith('Bearer ')) return { error: 'Silakan login kembali.', status: 401 as const };
  const userDb = createClient(url, anonKey, { global: { headers: { Authorization: authorization } } });
  const { data: { user }, error } = await userDb.auth.getUser();
  if (error || !user) return { error: 'Sesi login tidak valid.', status: 401 as const };
  const { data: membership, error: memberError } = await userDb.from('company_members')
    .select('role').eq('company_id', companyId).eq('user_id', user.id).eq('active', true)
    .in('role', ['owner', 'manager']).maybeSingle();
  if (memberError || !membership) return { error: 'Akses owner/manajer diperlukan.', status: 403 as const };
  return { user, authorization, anonKey };
}

function callbackUri(provider: string) {
  const url = Deno.env.get('SUPABASE_URL');
  if (!url) throw new Error('SUPABASE_URL is not configured');
  return `${url}/functions/v1/social-integrations?action=callback&provider=${provider}`;
}

async function providerJson(url: string, init?: RequestInit) {
  const response = await fetch(url, { ...init, cache: 'no-store' });
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    const message = body?.error?.message || body?.error_description || body?.message || `Platform request failed (${response.status})`;
    throw new Error(String(message).slice(0, 400));
  }
  if (body?.error && body.error.code !== 'ok') throw new Error(String(body.error.message || body.error_description || body.error).slice(0, 400));
  return body;
}

async function storeAccount(input: {
  companyId: string; userId: string; provider: 'instagram' | 'tiktok'; externalId: string;
  displayName: string; accessToken: string; refreshToken?: string; accessExpiresAt?: string;
  refreshExpiresAt?: string; scopes: string[];
}) {
  const db = serviceDb();
  const { error } = await db.from('social_accounts').upsert({
    company_id: input.companyId,
    provider: input.provider,
    external_account_id: input.externalId,
    display_name: input.displayName,
    encrypted_access_token: await encryptToken(input.accessToken),
    encrypted_refresh_token: input.refreshToken ? await encryptToken(input.refreshToken) : null,
    access_token_expires_at: input.accessExpiresAt || null,
    refresh_token_expires_at: input.refreshExpiresAt || null,
    granted_scopes: input.scopes,
    connected_by: input.userId,
    connected_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  }, { onConflict: 'company_id,provider' });
  if (error) throw new Error('Akun platform tidak dapat disimpan.');
}

async function callback(req: Request, provider: string) {
  const incoming = new URL(req.url);
  const state = incoming.searchParams.get('state') || '';
  const code = incoming.searchParams.get('code') || '';
  const appOrigin = Deno.env.get('APP_ORIGIN') || 'https://kantor-rio-els-ai.pages.dev';
  let companyId = '';
  const finish = (result: string) => {
    const target = new URL('/', appOrigin);
    target.searchParams.set('social_connection', result);
    target.searchParams.set('provider', provider);
    if (companyId) target.searchParams.set('company', companyId);
    return redirect(target.toString());
  };
  if (!state || !code || !['instagram', 'tiktok'].includes(provider)) return finish('failed');
  const db = serviceDb();
  const stateHash = await digest(state);
  const { data, error } = await db.from('social_oauth_states').select('*').eq('state_hash', stateHash)
    .eq('provider', provider).is('consumed_at', null).gt('expires_at', new Date().toISOString()).maybeSingle();
  if (error || !data) return finish('failed');
  const stateRow = data as Record<string, unknown>;
  companyId = String(data.company_id);
  const { error: consumeError } = await db.from('social_oauth_states').update({ consumed_at: new Date().toISOString() })
    .eq('state_hash', stateHash).is('consumed_at', null);
  if (consumeError) return finish('failed');

  try {
    const redirectUri = String(stateRow.redirect_uri);
    if (provider === 'tiktok') {
      const clientKey = Deno.env.get('TIKTOK_CLIENT_KEY');
      const clientSecret = Deno.env.get('TIKTOK_CLIENT_SECRET');
      if (!clientKey || !clientSecret) throw new Error('TikTok OAuth is not configured');
      const token = await providerJson('https://open.tiktokapis.com/v2/oauth/token/', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_key: clientKey, client_secret: clientSecret, code,
          grant_type: 'authorization_code', redirect_uri: redirectUri,
        }),
      });
      if (token.error || !token.access_token || !token.open_id) throw new Error('TikTok did not return an authorized account');
      const user = await providerJson('https://open.tiktokapis.com/v2/user/info/?fields=open_id,display_name', {
        headers: { authorization: `Bearer ${token.access_token}` },
      });
      await storeAccount({
        companyId, userId: String(stateRow.user_id), provider: 'tiktok',
        externalId: token.open_id, displayName: user.data?.user?.display_name || token.open_id,
        accessToken: token.access_token, refreshToken: token.refresh_token,
        accessExpiresAt: new Date(Date.now() + Number(token.expires_in || 0) * 1000).toISOString(),
        refreshExpiresAt: new Date(Date.now() + Number(token.refresh_expires_in || 0) * 1000).toISOString(),
        scopes: String(token.scope || '').split(',').filter(Boolean),
      });
    } else {
      const appId = Deno.env.get('META_APP_ID');
      const appSecret = Deno.env.get('META_APP_SECRET');
      if (!appId || !appSecret) throw new Error('Meta OAuth is not configured');
      const version = Deno.env.get('META_GRAPH_API_VERSION') || 'v23.0';
      const tokenUrl = new URL(`https://graph.facebook.com/${version}/oauth/access_token`);
      tokenUrl.search = new URLSearchParams({ client_id: appId, client_secret: appSecret, code, redirect_uri: redirectUri }).toString();
      const shortToken = await providerJson(tokenUrl.toString());
      const longUrl = new URL(`https://graph.facebook.com/${version}/oauth/access_token`);
      longUrl.search = new URLSearchParams({ grant_type: 'fb_exchange_token', client_id: appId, client_secret: appSecret, fb_exchange_token: shortToken.access_token }).toString();
      const longToken = await providerJson(longUrl.toString());
      const pagesUrl = new URL(`https://graph.facebook.com/${version}/me/accounts`);
      pagesUrl.search = new URLSearchParams({ fields: 'id,name,access_token,instagram_business_account{id,username}', access_token: longToken.access_token }).toString();
      const pages = await providerJson(pagesUrl.toString());
      const linkedPage = (pages.data || []).find((page: Record<string, any>) => page.instagram_business_account?.id);
      if (!linkedPage) throw new Error('Tidak ditemukan akun Instagram Professional yang terhubung ke Facebook Page.');
      const ig = linkedPage.instagram_business_account;
      await storeAccount({
        companyId, userId: String(stateRow.user_id), provider: 'instagram',
        externalId: ig.id, displayName: ig.username || linkedPage.name || ig.id,
        accessToken: linkedPage.access_token || longToken.access_token,
        accessExpiresAt: linkedTokenExpiry(longToken.expires_in),
        scopes: String(shortToken.scope || '').split(',').filter(Boolean),
      });
    }
    return finish('connected');
  } catch (error) {
    console.error('social_oauth_callback_failed', provider, error instanceof Error ? error.message : 'unknown error');
    return finish('failed');
  }
}

function linkedTokenExpiry(seconds: unknown) {
  const value = Number(seconds || 0);
  return value > 0 ? new Date(Date.now() + value * 1000).toISOString() : null;
}

async function tiktokInsights(account: Record<string, any>) {
  let accessToken = await decryptToken(account.encrypted_access_token);
  const expiresAt = account.access_token_expires_at ? new Date(account.access_token_expires_at).getTime() : 0;
  if (expiresAt && expiresAt < Date.now() + 5 * 60 * 1000) {
    if (!account.encrypted_refresh_token) throw new Error('TikTok token expired. Reconnect the account.');
    const clientKey = Deno.env.get('TIKTOK_CLIENT_KEY');
    const clientSecret = Deno.env.get('TIKTOK_CLIENT_SECRET');
    if (!clientKey || !clientSecret) throw new Error('TikTok OAuth is not configured');
    const refreshed = await providerJson('https://open.tiktokapis.com/v2/oauth/token/', {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_key: clientKey, client_secret: clientSecret,
        grant_type: 'refresh_token', refresh_token: await decryptToken(account.encrypted_refresh_token),
      }),
    });
    accessToken = refreshed.access_token;
    const { error } = await serviceDb().from('social_accounts').update({
      encrypted_access_token: await encryptToken(accessToken),
      encrypted_refresh_token: refreshed.refresh_token ? await encryptToken(refreshed.refresh_token) : account.encrypted_refresh_token,
      access_token_expires_at: linkedTokenExpiry(refreshed.expires_in),
      refresh_token_expires_at: linkedTokenExpiry(refreshed.refresh_expires_in),
      updated_at: new Date().toISOString(),
    }).eq('id', account.id);
    if (error) throw new Error('Refreshed TikTok token could not be saved');
  }
  const profile = await providerJson('https://open.tiktokapis.com/v2/user/info/?fields=open_id,display_name', {
    headers: { authorization: `Bearer ${accessToken}` },
  });
  const videos = await providerJson('https://open.tiktokapis.com/v2/video/list/?fields=id,title,video_description,create_time,share_url,view_count,like_count,comment_count,share_count', {
    method: 'POST', headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' },
    body: JSON.stringify({ max_count: 20 }),
  });
  return {
    provider: 'TikTok',
    account: profile.data?.user?.display_name || account.display_name,
    scopeNote: 'Statistik 20 video terakhir yang diizinkan TikTok API; bukan seluruh analitik Business.',
    videos: (videos.data?.videos || []).map((video: Record<string, unknown>) => ({
      id: video.id, title: video.title || video.video_description || '',
      createdAt: video.create_time, url: video.share_url,
      views: video.view_count, likes: video.like_count, comments: video.comment_count, shares: video.share_count,
    })),
    hasMore: Boolean(videos.data?.has_more),
  };
}

async function instagramInsights(account: Record<string, any>) {
  const token = await decryptToken(account.encrypted_access_token);
  const version = Deno.env.get('META_GRAPH_API_VERSION') || 'v23.0';
  const base = `https://graph.facebook.com/${version}`;
  const profileUrl = new URL(`${base}/${encodeURIComponent(account.external_account_id)}`);
  profileUrl.search = new URLSearchParams({ fields: 'id,username,followers_count,media_count', access_token: token }).toString();
  const profile = await providerJson(profileUrl.toString());
  const mediaUrl = new URL(`${base}/${encodeURIComponent(account.external_account_id)}/media`);
  mediaUrl.search = new URLSearchParams({ fields: 'id,caption,media_type,timestamp,permalink,like_count,comments_count', limit: '20', access_token: token }).toString();
  const media = await providerJson(mediaUrl.toString());
  return {
    provider: 'Instagram',
    account: profile.username || account.display_name,
    followers: profile.followers_count,
    mediaCount: profile.media_count,
    media: (media.data || []).map((item: Record<string, unknown>) => ({
      id: item.id, caption: item.caption, type: item.media_type, createdAt: item.timestamp,
      url: item.permalink, likes: item.like_count, comments: item.comments_count,
    })),
    scopeNote: 'Follower dan jumlah media akun, serta interaksi dasar pada 20 media terbaru.',
  };
}

Deno.serve(async (req: Request) => {
  const origin = req.headers.get('origin');
  const appOrigin = Deno.env.get('APP_ORIGIN') || 'https://kantor-rio-els-ai.pages.dev';
  if (req.method === 'OPTIONS') {
    if (origin && origin !== appOrigin) return json({ error: 'Origin not allowed' }, 403, null);
    return new Response('ok', { status: 200, headers: {
    'access-control-allow-origin': origin || appOrigin,
    'access-control-allow-headers': 'authorization, apikey, content-type',
    'access-control-allow-methods': 'POST, OPTIONS',
    vary: 'Origin',
  } });
  }
  const url = new URL(req.url);
  if (req.method === 'GET' && url.searchParams.get('action') === 'callback') {
    return callback(req, url.searchParams.get('provider') || '');
  }
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405, origin);
  if (origin && origin !== appOrigin) return json({ error: 'Origin not allowed' }, 403, origin);
  let input: Record<string, unknown>;
  try { input = await req.json(); } catch { return json({ error: 'Invalid request body' }, 400, origin); }
  const companyId = typeof input.companyId === 'string' ? input.companyId : '';
  const auth = await authorize(req, companyId);
  if ('error' in auth) return json({ error: auth.error }, auth.status, origin);
  const provider = input.provider;
  if (provider !== 'instagram' && provider !== 'tiktok' && !(input.action === 'insights' && provider === 'all')) {
    return json({ error: 'Unsupported provider' }, 400, origin);
  }
  const db = serviceDb();

  if (input.action === 'connect') {
    const state = base64Url(crypto.getRandomValues(new Uint8Array(32)));
    const redirectUri = callbackUri(provider);
    const { error } = await db.from('social_oauth_states').insert({
      state_hash: await digest(state), company_id: companyId, user_id: auth.user.id,
      provider, redirect_uri: redirectUri,
      expires_at: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
    });
    if (error) return json({ error: 'OAuth state could not be created.' }, 500, origin);
    const authUrl = provider === 'tiktok'
      ? new URL('https://www.tiktok.com/v2/auth/authorize/')
      : new URL(`https://www.facebook.com/${Deno.env.get('META_GRAPH_API_VERSION') || 'v23.0'}/dialog/oauth`);
    const clientId = provider === 'tiktok' ? Deno.env.get('TIKTOK_CLIENT_KEY') : Deno.env.get('META_APP_ID');
    if (!clientId) return json({ error: `${provider} OAuth client is not configured.` }, 503, origin);
    authUrl.search = new URLSearchParams({
      ...(provider === 'tiktok'
        ? { client_key: clientId, scope: 'user.info.basic,video.list' }
        : { client_id: clientId, scope: 'pages_show_list,instagram_basic,instagram_manage_insights' }),
      response_type: 'code', redirect_uri: redirectUri, state,
    }).toString();
    return json({ authorizeUrl: authUrl.toString() }, 200, origin);
  }

  if (input.action === 'status') {
    const { data, error } = await db.from('social_accounts').select('provider,external_account_id,display_name,connected_at,access_token_expires_at,granted_scopes').eq('company_id', companyId);
    if (error) return json({ error: 'Connection status could not be loaded.' }, 500, origin);
    return json({ accounts: data || [] }, 200, origin);
  }

  if (input.action === 'disconnect') {
    const { error } = await db.from('social_accounts').delete().eq('company_id', companyId).eq('provider', provider);
    if (error) return json({ error: 'Social account could not be disconnected.' }, 500, origin);
    return json({ disconnected: true }, 200, origin);
  }

  if (input.action === 'insights') {
    const requested = input.provider === 'all' ? ['instagram', 'tiktok'] : [provider];
    const { data: accounts, error } = await db.from('social_accounts').select('*').eq('company_id', companyId).in('provider', requested);
    if (error) return json({ error: 'Social account status could not be loaded.' }, 500, origin);
    const results: Record<string, unknown> = {};
    for (const account of accounts || []) {
      try {
        results[account.provider] = account.provider === 'tiktok'
          ? await tiktokInsights(account)
          : await instagramInsights(account);
      } catch (error) {
        results[account.provider] = { error: error instanceof Error ? error.message : 'Insights request failed' };
      }
    }
    return json({ insights: results }, 200, origin);
  }
  return json({ error: 'Unsupported action' }, 400, origin);
});
