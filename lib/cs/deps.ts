// Build the real dependencies for the customer service pipeline (routes and cron).
import type { SupabaseClient } from '@supabase/supabase-js'
import { sendTeamEmail } from '@/lib/email/send-email'
import { shopifyConfigured } from '@/lib/orders/shopify'
import { loadTargets } from '@/lib/orders/targets'
import { httpAddressDeps } from './address'
import { anthropicAi } from './ai'
import type { CsDeps } from './core'
import { gmailStatus, httpGmail } from './gmail'
import { shopifyOrdersByEmail, shopifyOrdersByName } from './link'
import { loadCsSettings } from './settings'

export async function realDeps(db: SupabaseClient, now = new Date()): Promise<CsDeps> {
  const [settings, targets, gs] = await Promise.all([loadCsSettings(db), loadTargets(db), gmailStatus(db)])
  return {
    db,
    ai: anthropicAi(settings.model),
    gmail: gs.connected ? httpGmail(db) : null,
    now,
    settings,
    targets,
    shopifyByEmail: shopifyConfigured() ? shopifyOrdersByEmail : null,
    shopifyByName: shopifyConfigured() ? shopifyOrdersByName : null,
    address: shopifyConfigured() ? httpAddressDeps(db) : null,
    sendEmail: sendTeamEmail,
  }
}
