export interface Sender {
  readonly from_name?: string | null | undefined;
  readonly reply_to?: string | null | undefined;
}

/** Sender an email goes out with, in the order of the sending worker: the email, its template, the settings. */
export function effectiveSender(
  own: Sender,
  template: Sender | undefined,
  settings: (Sender & { readonly from_email: string | null }) | undefined,
): { name: string; email: string; replyTo: string } {
  return {
    name: own.from_name || template?.from_name || settings?.from_name || '',
    email: settings?.from_email ?? '',
    replyTo: own.reply_to || template?.reply_to || settings?.reply_to || '',
  };
}
