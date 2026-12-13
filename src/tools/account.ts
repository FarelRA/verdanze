/**
 * Account reads: orders, vouchers, coins, notifications.
 *
 * These read the user's own data, so output deliberately leaves out personal
 * details Tokopedia returns alongside it (delivery address, phone number).
 */
import { registerGetCoins } from './account/coins.js';
import { registerGetOrderDetail } from './account/detail.js';
import { registerGetNotifications } from './account/notifications.js';
import { registerGetOrders } from './account/orders.js';
import { registerGetMyVouchers } from './account/vouchers.js';


export function registerAccountTools(): void {
  registerGetOrders();
  registerGetOrderDetail();
  registerGetMyVouchers();
  registerGetCoins();
  registerGetNotifications();
}
