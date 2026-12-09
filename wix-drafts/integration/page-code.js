// Page code: Gutschein-Shop test. HTML component ID: voucherHtml.
// Only admins may call the backend. Keep page access restricted too.
import { startVoucherTest } from 'backend/voucherShop.web';
import wixLocationFrontend from 'wix-location-frontend';
$w.onReady(function () {
  let busy = false;
  const frame = $w('#voucherHtml');
  frame.onMessage(async (event) => {
    const data = event.data;
    if (!data || typeof data !== 'object') return;
    if (data.type === 'VOUCHER_READY') { frame.postMessage({type:'VOUCHER_ENABLED'}); return; }
    if (data.type !== 'VOUCHER_CHECKOUT' || busy) return;
    busy = true;
    try {
      const result = await startVoucherTest({amount:data.amount,email:data.email,message:data.message});
      wixLocationFrontend.to(result.url);
    } catch (e) {
      frame.postMessage({type:'VOUCHER_ERROR'});
      busy = false;
    }
  });
});