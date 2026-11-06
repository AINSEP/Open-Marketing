/** Presentation labels only; server identities and capability decisions stay unchanged. */
const names: Record<string, string> = {
  'om-playbook': 'Open Marketing guide', 'seo': 'SEO', 'openai': 'OpenAI', 'google': 'Google Gemini',
  'anthropic': 'Anthropic Claude', 'higgsfield-media': 'Higgsfield Media', 'amazon-ses': 'Amazon SES',
  'twilio-sms': 'Twilio SMS', 'whatsapp-business': 'WhatsApp Business', 'linkedin-ads': 'LinkedIn Ads',
  'tiktok-ads': 'TikTok Ads', 'naver-ads': 'Naver Ads', 'kakao-ads': 'Kakao Ads', 'vk-ads': 'VK Ads',
  'line-ads': 'LINE Ads', 'x-ads': 'X Ads',
};
/** O(n) characters; unknown add-ons keep their supplied names with readable separators. */
export function addonName(required: { name: string }): string {
  return names[required.name] ?? required.name.replace(/[-_]+/g, ' ').replace(/\b\w/g, letter => letter.toUpperCase());
}
/** Hide host rollout jargon while retaining capability, approval and paused-state wording. */
export function addonDescription(required: { description: string }): string {
  return required.description.replace(/(?:[.;]\s*)?(?:disabled (?:pending|until|fixture)|wiring pending)[^.]*\.?/gi, '')
    .replace(/unadmitted/gi, 'unavailable').replace(/\bR2\b/g, 'storage').replace(/\s+/g, ' ').trim()
    || 'Additional tools and instructions for the assistant.';
}
