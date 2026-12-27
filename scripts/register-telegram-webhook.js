import 'dotenv/config';

const botToken = process.env.TELEGRAM_BOT_TOKEN?.trim();
const webhookSecret = process.env.TELEGRAM_WEBHOOK_SECRET?.trim();
const rawBaseUrl = (
  process.argv[2] ||
  process.env.BACKEND_PUBLIC_URL ||
  'https://YOUR-RENDER-BACKEND-URL'
).trim();

if (!botToken) {
  console.error('Error: TELEGRAM_BOT_TOKEN is missing in backend/.env');
  process.exit(1);
}

if (!webhookSecret) {
  console.error('Error: TELEGRAM_WEBHOOK_SECRET is missing in backend/.env');
  process.exit(1);
}

if (!/^[A-Za-z0-9_-]{1,256}$/.test(webhookSecret)) {
  console.error(
    'Error: TELEGRAM_WEBHOOK_SECRET must be 1-256 characters containing only A-Z, a-z, 0-9, _ or -',
  );
  process.exit(1);
}

if (rawBaseUrl.includes('YOUR-RENDER-BACKEND-URL')) {
  console.error(
    'Error: Please pass your real Render backend URL as an argument or set BACKEND_PUBLIC_URL.\n' +
      'Example: npm run telegram:webhook:set -- https://your-service.onrender.com',
  );
  process.exit(1);
}

let webhookUrl;
try {
  const parsed = new URL(rawBaseUrl);
  if (parsed.protocol !== 'https:') {
    throw new Error('HTTPS required');
  }
  const cleanOrigin = parsed.origin;
  webhookUrl = `${cleanOrigin}/telegram/webhook`;
} catch {
  console.error(
    'Error: Backend URL must be a valid https:// URL (e.g. https://your-service.onrender.com)',
  );
  process.exit(1);
}

try {
  const response = await fetch(
    `https://api.telegram.org/bot${botToken}/setWebhook`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url: webhookUrl,
        secret_token: webhookSecret,
      }),
    },
  );

  const result = await response.json();

  if (!response.ok || !result?.ok) {
    console.error(
      `Telegram setWebhook failed: ok=${Boolean(result?.ok)} description=${result?.description ?? 'Unknown error'}`,
    );
    process.exit(1);
  }

  console.log(
    `Telegram setWebhook succeeded: ok=${result.ok} description=${result.description ?? 'Webhook was set'}`,
  );
} catch {
  console.error('Error: Failed to reach Telegram Bot API');
  process.exit(1);
}
