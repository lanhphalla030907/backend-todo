import 'dotenv/config';

const botToken = process.env.TELEGRAM_BOT_TOKEN?.trim();

if (!botToken) {
  console.error('Error: TELEGRAM_BOT_TOKEN is missing in backend/.env');
  process.exit(1);
}

try {
  const response = await fetch(
    `https://api.telegram.org/bot${botToken}/getWebhookInfo`,
  );
  const data = await response.json();

  if (!response.ok || !data?.ok) {
    console.error(
      `Telegram getWebhookInfo failed: ok=${Boolean(data?.ok)} description=${data?.description ?? 'Unknown error'}`,
    );
    process.exit(1);
  }

  const info = data.result ?? {};
  const lastErrorDate =
    typeof info.last_error_date === 'number'
      ? new Date(info.last_error_date * 1000).toISOString()
      : null;

  console.log(
    JSON.stringify(
      {
        url: info.url ?? '',
        has_custom_certificate: Boolean(info.has_custom_certificate),
        pending_update_count: info.pending_update_count ?? 0,
        last_error_date: lastErrorDate,
        last_error_message: info.last_error_message ?? null,
        ip_address: info.ip_address ?? null,
      },
      null,
      2,
    ),
  );
} catch {
  console.error('Error: Failed to reach Telegram Bot API');
  process.exit(1);
}
