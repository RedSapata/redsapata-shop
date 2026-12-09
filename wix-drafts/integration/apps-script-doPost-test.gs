// Replace ONLY the original doPost(e) with this function in the user's existing Code.gs.
// Requires Script Properties SHOP_SECRET (32+ random characters) and TEST_RECIPIENT.
// Do not use the live Mollie key. Redeploy a new version of the EXISTING web app.
function doPost(e) {
  const reply = x => ContentService.createTextOutput(JSON.stringify(x)).setMimeType(ContentService.MimeType.JSON);
  try {
    const secret = prop_('SHOP_SECRET') || '';
    const recipient = (prop_('TEST_RECIPIENT') || '').trim().toLowerCase();
    const key = prop_('MOLLIE_API_KEY') || '';
    if (secret.length < 32 || !key.startsWith('test_') || !recipient ||
        prop_('THANKS_URL') !== 'https://www.sonnensteinloft.at/gutschein-danke') return reply({error:'test_not_configured'});
    const raw = e && e.postData && e.postData.contents;
    if (typeof raw !== 'string' || raw.length > 4096) return reply({error:'invalid_request'});
    const data = JSON.parse(raw);
    if (!data || data.secret !== secret || typeof data.email !== 'string' ||
        data.email.trim().toLowerCase() !== recipient) return reply({error:'not_authorized'});
    if (typeof data.amount !== 'number' || !Number.isFinite(data.amount) || data.amount<MIN || data.amount>MAX ||
        Math.abs(data.amount*100-Math.round(data.amount*100))>1e-6 ||
        typeof data.message !== 'string' || data.message.length>160) return reply({error:'invalid_request'});
    const url = createOrder_({amount:data.amount,email:recipient,message:data.message});
    if (typeof url !== 'string' || !/^https:\/\/(?:[A-Za-z0-9-]+\.)*mollie\.com(?:\/|$)/i.test(url)) return reply({error:'checkout_not_confirmed'});
    return reply({mode:'test',url});
  } catch (err) {
    // No API keys, shared secrets, email addresses or request bodies in logs.
    console.error('Internal voucher test request failed.');
    return reply({error:'checkout_not_confirmed'});
  }
}