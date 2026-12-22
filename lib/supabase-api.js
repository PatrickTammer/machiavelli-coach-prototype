const PUBLIC_SUPABASE_URL = 'https://xejtafyxfplzunuqolvz.supabase.co';
const PUBLIC_SUPABASE_KEY = 'sb_publishable_2YTRK9fux_7_rG8k32x-zw_QK_3dP8l';

export function supabaseConnection(env, token) {
  return {
    url: (env.SUPABASE_URL || PUBLIC_SUPABASE_URL).replace(/\/$/, ''),
    headers: { apikey: env.SUPABASE_ANON_KEY || PUBLIC_SUPABASE_KEY, Authorization: token }
  };
}
