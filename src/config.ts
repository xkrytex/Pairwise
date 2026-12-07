export interface AppConfig {
  supabaseUrl: string;
  supabaseAnonKey: string;
}

export function getConfig(): AppConfig {
  const supabaseUrl = import.meta.env.VITE_SUPABASE_URL?.trim();
  if (!supabaseUrl) {
    throw new Error('Missing VITE_SUPABASE_URL');
  }

  const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY?.trim();
  if (!supabaseAnonKey) {
    throw new Error('Missing VITE_SUPABASE_ANON_KEY');
  }

  return { supabaseUrl, supabaseAnonKey };
}
