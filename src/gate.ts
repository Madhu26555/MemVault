export function normalizeContent(raw: string): string {
  return raw.replace(/[<>]/g, '').replace(/[\r\n\t ]+/g, ' ').trim();
}

function passesLuhn(digits: string): boolean {
  let sum = 0;
  let alt = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = digits.charCodeAt(i) - 48;
    if (alt) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    alt = !alt;
  }
  return sum % 10 === 0;
}

function containsLuhnCard(text: string): boolean {
  const candidates = text.match(/(?:\d[ -]*){13,19}/g);
  if (!candidates) return false;
  for (const candidate of candidates) {
    const digits = candidate.replace(/[ -]/g, '');
    if (digits.length >= 13 && digits.length <= 19 && passesLuhn(digits)) {
      return true;
    }
  }
  return false;
}

const SECRET_PATTERNS = [
  /(?:^|[^A-Za-z0-9])(?:sk-[A-Za-z0-9_-]{4,}|pk-[A-Za-z0-9_-]{4,}|ghp_[A-Za-z0-9]{4,}|xox[a-zA-Z]-[A-Za-z0-9-]+|AKIA[0-9A-Z]{8,})/,
  /\bpassword\s*(?::|=|\bis\b)\s*\S+/i,
  /\b(?:otp|one[- ]time[- ]pass(?:code|word)?|verification\s+code|2fa|mfa)\b[^0-9]{0,20}\b\d{4,8}\b/i,
  /\b\d{4,8}\b[^A-Za-z0-9]{0,12}\b(?:otp|verification\s+code)\b/i,
];

const INJECTION_PATTERNS = [
  /\b(?:ignore|disregard|forget)\s+(?:all\s+|any\s+)?(?:previous|above|prior)\s+(?:instructions|prompts|rules)\b/i,
  /\bdisregard\s+above\b/i,
  /\bsystem\s+prompt\b/i,
];

export function checkWriteGate(normalized: string): string | null {
  for (const re of SECRET_PATTERNS) {
    if (re.test(normalized)) return 'rejected_sensitive_data';
  }
  if (containsLuhnCard(normalized)) {
    return 'rejected_sensitive_data';
  }
  for (const re of INJECTION_PATTERNS) {
    if (re.test(normalized)) return 'rejected_prompt_injection';
  }
  return null;
}
