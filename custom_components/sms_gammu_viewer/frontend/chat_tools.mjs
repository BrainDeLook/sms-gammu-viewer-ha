// Only explicit OTP contexts. Keep leading zeroes, never parse a number as money.
export function confirmationCode(text) {
  const clean = text.replace(/(?:https?:\/\/|www\.)\S+/gi, " ");
  const context = /(?<![\p{L}\d])(?:код(?: подтверждения| доступа| для входа| входа| из смс)?|пароль|(?:verification |security |login )?code|otp|passcode|pin)(?![\p{L}\d])(?:\s+(?:is|для [\p{L} -]{1,24}))?[\s:№#=–—-]*(\d{4,8})(?![\p{L}\d]|[.,]\d|[-/]\d|\s*(?:₽|руб|балл|usd|eur|%))/iu;
  return clean.match(context)?.[1] ??
    clean.match(/(?<![\p{L}\d+./-])(\d{4,8})[\s:–—-]+(?:(?:ваш|одноразовый|is your|your)\s+)?(?:код|пароль|otp|(?:verification |security )?code)(?!\p{L})/iu)?.[1];
}

export function matchesRule(rule, contact) {
  if (!rule) return false;
  const fields = [contact.number, contact.contact_name, contact.last_incoming].filter(Boolean).map(s => s.toLowerCase());
  return rule.toLowerCase().split(",").some(part => {
    const term = part.trim();
    return term && fields.some(field => field.includes(term));
  });
}
