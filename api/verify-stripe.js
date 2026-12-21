const crypto = require('crypto');

function generateSignedCode(days = 30) {
  const secret = (process.env.PREMIUM_SECRET || '').trim();
  const d = new Date();
  d.setDate(d.getDate() + days);

  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const expStr = `${y}${m}${day}`;

  const sig = crypto
    .createHmac('sha256', secret)
    .update(`PRO-${expStr}`)
    .digest('hex')
    .slice(0, 8)
    .toUpperCase();

  return { code: `PRO-${expStr}-${sig}`, expires: `${y}-${m}-${day}` };
}

module.exports = async function handler(req, res) {
  const sessionId = (req.query.session_id || '').trim();
  const stripeKey = (process.env.STRIPE_SECRET_KEY || '').trim();

  if (!sessionId || !stripeKey || !(process.env.PREMIUM_SECRET || '').trim()) {
    return res.status(400).json({ error: 'Brak danych sesji lub konfiguracji serwera.' });
  }

  try {
    const stripeRes = await fetch(
      `https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(sessionId)}`,
      { headers: { Authorization: `Bearer ${stripeKey}` } }
    );
    const session = await stripeRes.json();

    if (!stripeRes.ok || session.payment_status !== 'paid') {
      return res.status(402).json({ error: 'Płatność nie została jeszcze potwierdzona.' });
    }

    const result = generateSignedCode(30);
    return res.status(200).json({ valid: true, ...result });
  } catch (err) {
    console.error('Stripe verify error:', err);
    return res.status(500).json({ error: 'Błąd weryfikacji płatności.' });
  }
};
