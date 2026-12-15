import { Controller, Get, Param } from '@nestjs/common';
import { StoreResolver } from '../../common/tenant/store-resolver.service';
import { shopWhatsapp } from './shop-orders.service';

/**
 * What the storefront needs to know about the shop before it draws a page:
 * whether prices are shown (otherwise the basket becomes «قائمة الطلب») and
 * the WhatsApp number customers write to. Cached a minute by StoreResolver.
 */
@Controller('v1/:storeSlug/store-info')
export class StoreInfoController {
  constructor(private readonly stores: StoreResolver) {}

  @Get()
  async info(@Param('storeSlug') storeSlug: string) {
    const store = await this.stores.bySlug(storeSlug);
    return { name: store.name, showPrices: store.showPrices, whatsappNumber: shopWhatsapp(store) };
  }
}
