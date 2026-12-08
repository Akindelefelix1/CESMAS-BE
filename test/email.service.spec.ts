import 'reflect-metadata';
import { ConfigService } from '@nestjs/config';
import { EmailService } from '../src/auth/email.service';

const mailSettings = {
  ZOHO_MAIL_API_TOKEN: 'test-access-token',
  ZOHO_MAIL_API_URL: 'https://mail.zoho.com/api/accounts/123/messages',
  ZOHO_MAIL_FROM: 'verify@example.com',
  ZOHO_MAIL_FROM_NAME: 'CESMAS',
};

describe('Zoho Mail email service', () => {
  afterEach(() => jest.restoreAllMocks());

  it('sends verification mail through the configured Zoho Mail API', async () => {
    const fetchMock = jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 200 }));
    const service = new EmailService(new ConfigService(mailSettings));

    await service.sendInstitutionVerificationCode('admin@example.edu', 'Example <University>', '123456');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const request = fetchMock.mock.calls[0];
    if (!request) throw new Error('Zoho Mail API request was not made');
    const [url, options] = request;
    expect(url).toBe(mailSettings.ZOHO_MAIL_API_URL);
    expect(options?.headers).toEqual(expect.objectContaining({
      Authorization: 'Zoho-oauthtoken test-access-token',
      'Content-Type': 'application/json',
    }));
    expect(JSON.parse(String(options?.body))).toEqual(expect.objectContaining({
      fromAddress: 'verify@example.com',
      toAddress: 'admin@example.edu',
      subject: 'Verify your email for Example <University>',
      content: expect.stringContaining('<strong>CESMAS</strong>'),
      mailFormat: 'html',
      askReceipt: 'no',
    }));
  });

  it('sends a login alert with the secure opt-out link and clear instructions', async () => {
    const fetchMock = jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 200 }));
    const service = new EmailService(new ConfigService({ ...mailSettings, frontendOrigins: ['https://cesmas.onrender.com'] }));

    await service.sendLoginAlert('admin@example.edu', 'Example <Admin>', 'Example University', 'user-id.signature');

    const request = fetchMock.mock.calls[0];
    if (!request) throw new Error('Login alert request was not made');
    const payload = JSON.parse(String(request[1]?.body)) as { subject: string; content: string; toAddress: string };
    expect(payload.toAddress).toBe('admin@example.edu');
    expect(payload.subject).toContain('Example University');
    expect(payload.content).toContain('Hello Example &lt;Admin&gt;');
    expect(payload.content).toContain('https://cesmas.onrender.com/institution/login-alerts/unsubscribe?token=user-id.signature');
    expect(payload.content).toContain('confirm that you want to turn login alerts off');
    expect(payload.content).toContain('Profile settings');
  });

  it('refreshes an expired access token and retries the email request', async () => {
    const fetchMock = jest.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ access_token: 'fresh-token', expires_in: 3600 }), { status: 200 }))
      .mockResolvedValueOnce(new Response(null, { status: 200 }));
    const service = new EmailService(new ConfigService({
      ...mailSettings,
      ZOHO_MAIL_CLIENT_ID: 'client-id',
      ZOHO_MAIL_CLIENT_SECRET: 'client-secret',
      ZOHO_MAIL_REFRESH_TOKEN: 'refresh-token',
      ZOHO_MAIL_TOKEN_URL: 'https://accounts.zoho.com/oauth/v2/token',
    }));

    await service.sendInstitutionVerificationCode('admin@example.edu', 'Example Institution', '123456');

    expect(fetchMock).toHaveBeenCalledTimes(3);
    const retryRequest = fetchMock.mock.calls[2];
    if (!retryRequest) throw new Error('Zoho Mail API retry was not made');
    expect(retryRequest[1]?.headers).toEqual(expect.objectContaining({
      Authorization: 'Zoho-oauthtoken fresh-token',
    }));
  });

  it('returns an explicit service error when Zoho rejects the request', async () => {
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 403 }));
    const service = new EmailService(new ConfigService(mailSettings));

    await expect(service.sendInstitutionVerificationCode('admin@example.edu', 'Example Institution', '123456'))
      .rejects.toThrow('Zoho denied email access. Ensure the token has the ZohoMail.messages.CREATE scope and the sender mailbox is authorized.');
  });
});
