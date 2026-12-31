export function messagingFetch(required: { recipient: string; accountSid: string; messageSid: string }): typeof fetch;
export const mailFetch: typeof fetch;
export function templateMessageFetch(required: { accountId: string; phoneNumberId: string; messageId: string;
  recipient: string; template: { name: string; language: string } }): typeof fetch;
export const sesFetch: typeof fetch;
