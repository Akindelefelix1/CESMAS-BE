import { isDisposableEmail } from '../src/auth/disposable-email';

describe('isDisposableEmail', () => {
  it('rejects disposable domains without regard to email casing', () => {
    expect(isDisposableEmail('person@Mailinator.com')).toBe(true);
  });

  it('rejects subdomains of disposable wildcard domains', () => {
    expect(isDisposableEmail('person@sub.33mail.com')).toBe(true);
  });

  it('allows ordinary organization email domains', () => {
    expect(isDisposableEmail('person@cephas.edu.ng')).toBe(false);
  });
});
