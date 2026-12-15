// Creates the phone-audit test admin on a LOCAL Supabase only. Refuses any non-local URL.
// Run: LOCAL_SUPABASE_URL=http://127.0.0.1:54321 LOCAL_SERVICE_KEY=... node scripts/mobile/create-test-admin.mjs
import { createClient } from '@supabase/supabase-js'
const url = process.env.LOCAL_SUPABASE_URL
const key = process.env.LOCAL_SERVICE_KEY
if (!url || !/^http:\/\/(127\.0\.0\.1|localhost)/.test(url)) { console.error('Refusing: LOCAL_SUPABASE_URL must be a local URL'); process.exit(1) }
export const TEST_ADMIN = { email: 'phone-audit-admin@example.test', password: 'local-test-only-123', full_name: 'Test Admin (phone audit)' }
const sb = createClient(url, key, { auth: { persistSession: false } })
let { data: list } = await sb.auth.admin.listUsers()
let user = list?.users?.find((u) => u.email === TEST_ADMIN.email)
if (!user) {
  const { data, error } = await sb.auth.admin.createUser({ email: TEST_ADMIN.email, password: TEST_ADMIN.password, email_confirm: true })
  if (error) throw error
  user = data.user
}
const { error } = await sb.from('profiles').upsert({ id: user.id, full_name: TEST_ADMIN.full_name, role: 'super_admin', tour_status: 'completed' })
if (error) throw error
console.log('test admin ready', user.id)
