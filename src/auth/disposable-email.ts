import disposableEmailDomains = require('disposable-email-domains');
import disposableEmailWildcards = require('disposable-email-domains/wildcard.json');

const blockedDomains = new Set(disposableEmailDomains.map((domain) => domain.toLowerCase()));
const blockedSuffixes = disposableEmailWildcards.map((domain) => domain.toLowerCase().replace(/^\*\./, ''));

export function isDisposableEmail(email: string): boolean {
  const normalized = email.trim().toLowerCase();
  const separator = normalized.lastIndexOf('@');
  if (separator < 1 || separator === normalized.length - 1) return false;
  const domain = normalized.slice(separator + 1).replace(/\.$/, '');
  return blockedDomains.has(domain) || blockedSuffixes.some((suffix) => domain === suffix || domain.endsWith(`.${suffix}`));
}
