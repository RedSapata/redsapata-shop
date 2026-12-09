// Wix Velo backend/voucherShop.web.js. Admin-only test; do not make public.
import { webMethod, Permissions } from 'wix-web-module';
import { secrets } from 'wix-secrets-backend.v2';
import { elevate } from 'wix-auth';
import { fetch } from 'wix-fetch';
const getSecret = elevate(secrets.getSecretValue);
async function readSecret(name) {
  const result = await getSecret(name);
  const value = typeof result === 'string' ? result : result?.value;
  if (typeof value !== 'string' || !value) throw new Error('Test configuration incomplete.');
  return value;
}
export const startVoucherTest = webMethod(Permissions.Admin, async (input) => {
  const amount = input?.amount, email = input?.email, message = input?.message ?? '';
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount < 19 || amount > 500 || Math.abs(amount*100-Math.round(amount*100))>1e-6 ||
      typeof email !== 'string' || email.length>254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
      typeof message !== 'string' || message.length>160) throw new Error('Invalid test input.');
  const url = await readSecret('VOUCHER_SCRIPT_URL');
  const secret = await readSecret('VOUCHER_SHOP_SECRET');
  if (!/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(url) || secret.length<32) throw new Error('Test configuration incomplete.');
  const response = await fetch(url, {method:'post',headers:{'Content-Type':'application/json'},body:JSON.stringify({secret,amount,email:email.trim(),message})});
  if (!response.ok) throw new Error('Test checkout not confirmed.');
  const result = await response.json();
  if (result?.mode !== 'test' || typeof result?.url !== 'string' || !/^https:\/\/(?:[A-Za-z0-9-]+\.)*mollie\.com(?:\/|$)/i.test(result.url)) throw new Error('Test checkout not confirmed.');
  return {url:result.url};
});