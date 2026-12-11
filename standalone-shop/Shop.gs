// New file Shop.gs in the EXISTING Apps Script project.
// Internal test only: deploy with access "Only myself".
function doGet() {
  return HtmlService.createHtmlOutputFromFile('Shop')
    .setTitle('Sonnenstein Loft – Gutschein-Test')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

function startVoucherShopTest(data) {
  const key = prop_('MOLLIE_API_KEY') || '';
  if (!key.startsWith('test_')) throw new Error('Nur Testmodus erlaubt.');
  if (!prop_('THANKS_URL')) throw new Error('THANKS_URL fehlt.');
  const amount = data && data.amount;
  const message = data && data.message;
  if (typeof amount !== 'number' || !Number.isFinite(amount) ||
      amount < MIN || amount > MAX ||
      Math.abs(amount*100-Math.round(amount*100)) > 1e-6 ||
      typeof message !== 'string' || message.length > 160) {
    throw new Error('Ungültige Testbestellung.');
  }
  // Existing createOrder_ handles Mollie and Sheets. Never trust a browser-supplied recipient in this test.
  const url = createOrder_({
    amount: amount,
    email: 'office@redsapata.com',
    message: message
  });
  if (typeof url !== 'string' || !/^https:\/\/(?:[a-z0-9-]+\.)*mollie\.com\//i.test(url)) {
    throw new Error('Checkout nicht bestätigt.');
  }
  return {url: url};
}
