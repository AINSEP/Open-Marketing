/** Tools that only read, as the server declares them. A failed or interrupted call is a failed read:
 * nothing can have been written, so it is never an unconfirmed action and may simply be sent again.
 * Server-declared reads that change something for the user (browser tabs, handoff, stop, run cancel)
 * are left out on purpose.
 */
export const readOnlyTools: ReadonlySet<string> = new Set([
  'om_account_binding_get', 'om_ad_choices', 'om_ad_spend_cap_get', 'om_alerts_list', 'om_allowance_get',
  'om_audience_segment_members', 'om_audience_segments_list', 'om_brand_confirmed', 'om_brand_get',
  'om_campaign_reconcile_deployment', 'om_campaign_setup_check', 'om_chart_providers_list', 'om_contacts_list',
  'om_contacts_resolve', 'om_copy_list', 'om_creative_status', 'om_email_drafts_list', 'om_jobs_get', 'om_jobs_list',
  'om_lead_conversions_get', 'om_leads_list', 'om_measure_account_default', 'om_measure_grants_list',
  'om_measure_results', 'om_paid_sending_allowance_get', 'om_posts_list', 'om_privacy_status',
  'om_reports_export_csv', 'om_reports_get', 'om_reports_list', 'om_results_overview', 'om_safety_status',
  'om_tracking_readiness', 'om_web_events_snippet',
]);
