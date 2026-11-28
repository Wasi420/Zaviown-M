import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const respond = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { ...corsHeaders, 'Content-Type': 'application/json' },
});
const validUsername = (s: unknown): s is string => typeof s === 'string' && /^[a-z0-9._-]{3,32}$/.test(s.trim().toLowerCase());
const loginEmail = (username: string) => `${username.trim().toLowerCase()}@users.zeviown.app`;

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return respond({ error: 'Method not allowed' }, 405);

  const projectUrl = Deno.env.get('SUPABASE_URL') ?? '';
  const publicKey = Deno.env.get('SUPABASE_ANON_KEY') ?? Deno.env.get('SUPABASE_PUBLISHABLE_KEY') ?? '';
  const secretKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? Deno.env.get('SUPABASE_SECRET_KEY') ?? '';
  if (!projectUrl || !publicKey || !secretKey) return respond({ error: 'Server Supabase environment variables are missing.' }, 500);

  const authHeader = req.headers.get('Authorization') || '';
  const token = authHeader.replace(/^Bearer\s+/i, '');
  if (!token) return respond({ error: 'Sign in is required.' }, 401);

  const userClient = createClient(projectUrl, publicKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const admin = createClient(projectUrl, secretKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: userData, error: userError } = await userClient.auth.getUser(token);
  if (userError || !userData.user) return respond({ error: 'Your session is invalid or expired.' }, 401);

  const { data: actor, error: actorError } = await admin.from('profiles')
    .select('id,name,username,role,owner_id').eq('id', userData.user.id).single();
  if (actorError || !actor) return respond({ error: 'Your Zeviown profile was not found.' }, 403);
  if (actor.role !== 'owner') return respond({ error: 'Only the owner can manage staff accounts.' }, 403);

  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return respond({ error: 'Invalid JSON body.' }, 400); }
  const action = body.action;

  if (action === 'create') {
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const username = typeof body.username === 'string' ? body.username.trim().toLowerCase() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    if (!name || name.length > 80 || !validUsername(username) || password.length < 8 || password.length > 128) {
      return respond({ error: 'Provide a name, a valid username (3–32 characters), and a password of at least 8 characters.' }, 400);
    }
    const { data: created, error: createError } = await admin.auth.admin.createUser({
      email: loginEmail(username), password, email_confirm: true,
      user_metadata: { display_name: name },
    });
    if (createError || !created.user) return respond({ error: createError?.message || 'Could not create authentication user.' }, 400);
    const { error: profileInsertError } = await admin.from('profiles').insert({
      id: created.user.id, name, username, role: 'staff', owner_id: actor.owner_id,
    });
    if (profileInsertError) {
      await admin.auth.admin.deleteUser(created.user.id);
      return respond({ error: profileInsertError.message }, 400);
    }
    return respond({ success: true, user: { id: created.user.id, name, username, role: 'staff' } });
  }

  if (action === 'delete') {
    const userId = typeof body.userId === 'string' ? body.userId : '';
    if (!userId || userId === actor.id) return respond({ error: 'Choose a staff account to remove.' }, 400);
    const { data: target, error: targetError } = await admin.from('profiles')
      .select('id,role,owner_id').eq('id', userId).single();
    if (targetError || !target || target.owner_id !== actor.owner_id || target.role !== 'staff') {
      return respond({ error: 'That staff account was not found in your workspace.' }, 404);
    }
    const { error } = await admin.auth.admin.deleteUser(userId);
    if (error) return respond({ error: error.message }, 400);
    return respond({ success: true });
  }

  if (action === 'update-username') {
    const username = typeof body.username === 'string' ? body.username.trim().toLowerCase() : '';
    if (!validUsername(username)) return respond({ error: 'Username must be 3–32 letters, numbers, dots, underscores or hyphens.' }, 400);
    const { data: updatedAuth, error: authUpdateError } = await admin.auth.admin.updateUserById(actor.id, {
      email: loginEmail(username), email_confirm: true,
    });
    if (authUpdateError) return respond({ error: authUpdateError.message }, 400);
    const { error: profileUpdateError } = await admin.from('profiles').update({ username }).eq('id', actor.id);
    if (profileUpdateError) {
      await admin.auth.admin.updateUserById(actor.id, { email: loginEmail(actor.username), email_confirm: true });
      return respond({ error: profileUpdateError.message }, 400);
    }
    return respond({ success: true, username, emailUpdated: !!updatedAuth.user });
  }

  return respond({ error: 'Unknown action.' }, 400);
});
