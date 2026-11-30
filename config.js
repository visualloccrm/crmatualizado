/* =====================================================================
   VisualLoc CRM — ligação com o Supabase
   Cole aqui os dois valores de: Supabase > Project Settings > API
   (a "anon public key" pode ficar no site: quem protege os dados são
   as regras de segurança criadas pelo arquivo supabase.sql)
   ===================================================================== */
window.VL_CONFIG = {
  supabaseUrl: "COLE_AQUI_A_PROJECT_URL",        // ex.: https://abcdefghij.supabase.co
  supabaseAnonKey: "COLE_AQUI_A_ANON_PUBLIC_KEY"  // começa com eyJ...
};
