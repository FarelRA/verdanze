import { registerAccountTools } from './account.js';
import { registerActionTools } from './actions.js';
import { registerCartTools } from './cart.js';
import { registerCheckoutTools } from './checkout.js';
import { registerDiscoverTools } from './discover.js';
import { registerFlashSaleTools } from './flashsale.js';
import { registerProductTools } from './product.js';
import { registerReviewTools } from './reviews.js';
import { registerSearchTools } from './search.js';
import { registerShopTools } from './shop.js';
import { registerStatusTools } from './status.js';
import { registerVariantTools } from './variants.js';

/** Populate the TOOLS registry. Called once by both the daemon and thin clients. */
export function registerAllTools(): void {
  registerSearchTools();
  registerDiscoverTools();
  registerProductTools();
  registerVariantTools();
  registerReviewTools();
  registerShopTools();
  registerFlashSaleTools();
  registerStatusTools();
  registerAccountTools();
  registerCartTools();
  registerCheckoutTools();
  registerActionTools();
}
