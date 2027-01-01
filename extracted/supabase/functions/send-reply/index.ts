// send-reply: sends a reply email to a contact-form message through Resend.
// Only the portfolio owner (admin login) can call it, so nobody else can send mail from your account.
// Secrets: RESEND_API_KEY (needed), RESEND_FROM (optional, example: Punit Kundu <hello@yourdomain.com>)
const OWNER = 'kundupunit927@gmail.com';
const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (b: Record<string, unknown>, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } });

const hits: number[] = [];
function limited(): boolean {
  const now = Date.now();
  while (hits.length && now - hits[0] > 3600_000) hits.shift();
  if (hits.length >= 20) return true;
  hits.push(now);
  return false;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
  try {
    const auth = req.headers.get('Authorization') || '';
    const u = await fetch(`${Deno.env.get('SUPABASE_URL')}/auth/v1/user`, { headers: { Authorization: auth, apikey: Deno.env.get('SUPABASE_ANON_KEY') || '' } });
    const user = u.ok ? await u.json() : null;
    if (!user) return json({ error: 'Authentication required. Sign in as admin.' }, 401);
    if (user.email !== OWNER) return json({ error: 'Not allowed' }, 403);
    if (limited()) return json({ error: 'Too many emails in the last hour. Try again later.' }, 429);

    const key = (Deno.env.get('RESEND_API_KEY') || '').trim();
    if (!key) return json({ error: 'Email service is not configured (RESEND_API_KEY is missing)' }, 503);

    const { to, subject, text } = await req.json();
    if (typeof to !== 'string' || typeof subject !== 'string' || typeof text !== 'string') return json({ error: 'Missing fields' }, 400);
    const cleanTo = to.trim(), cleanSubject = subject.trim(), cleanText = text.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanTo)) return json({ error: 'Invalid recipient email' }, 400);
    if (!cleanSubject || cleanSubject.length > 200) return json({ error: 'Subject is required and must be under 200 characters' }, 400);
    if (!cleanText || cleanText.length > 10000) return json({ error: 'Reply is required and must be under 10,000 characters' }, 400);

    const from = (Deno.env.get('RESEND_FROM') || '').trim() || 'Punit Kundu <onboarding@resend.dev>';
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from, to: [cleanTo], subject: cleanSubject, text: cleanText }),
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) return json({ error: (data as any)?.message || `Email service error (${r.status})` }, 502);
    return json({ success: true, data });
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : 'Email send failed' }, 500);
  }
});
