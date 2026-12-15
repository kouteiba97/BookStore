import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { INVENTORY_STATUSES } from '../../../../common/validation/query';
import { PRICE_VISIBILITIES } from '../../../../common/pricing/price-visibility';

export class InventoryDto {
  @IsIn(INVENTORY_STATUSES)
  status: 'available' | 'on_request' | 'rare';

  @IsOptional()
  @IsInt()
  @Min(0)
  @Type(() => Number)
  stock?: number | null;
}

export class UpsertBookDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  title: string;

  // Category stays single-valued. The form may send either an existing id OR a
  // free-text name; when only a name is given the service finds-or-creates it,
  // falling back to "غير مصنف" when neither is provided.
  @IsOptional()
  @IsString()
  categoryId?: string | null;

  @IsOptional()
  @IsString()
  categoryName?: string | null;

  // ── Authors (many) ────────────────────────────────────────────────
  // Order is meaningful: index 0 is the primary author. Ids and names are
  // merged, ids first; names are found-or-created by the service.
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  authorIds?: string[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  authorNames?: string[];

  // ── Publishers (many) ─────────────────────────────────────────────
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  publisherIds?: string[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  publisherNames?: string[];

  // ── Deprecated singular aliases ───────────────────────────────────
  // Kept so existing clients (the Flutter apps, Quick Add, CSV import) keep
  // working unchanged. The service folds these into the arrays above.
  @IsOptional()
  @IsString()
  authorId?: string | null;

  @IsOptional()
  @IsString()
  authorName?: string | null;

  @IsOptional()
  @IsString()
  publisherId?: string | null;

  @IsOptional()
  @IsString()
  publisherName?: string | null;

  @IsOptional()
  @IsString()
  countryId?: string | null;

  @IsOptional()
  @IsString()
  countryName?: string | null;

  /// Public blurb about the work, shown under "عن الكتاب".
  @IsOptional()
  @IsString()
  description?: string | null;

  /// Concrete extra detail the title cannot carry (edition, volumes, binding,
  /// condition…), shown under "معلومات إضافية".
  @IsOptional()
  @IsString()
  notes?: string | null;

  @IsOptional()
  @IsInt()
  @Type(() => Number)
  year?: number | null;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Type(() => Number)
  price?: number | null;

  /** Purchase price — admin-only, never shown on the storefront. */
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Type(() => Number)
  costPrice?: number | null;

  /** Storefront price display: follow the store setting, or force show / hide. */
  @IsOptional()
  @IsIn(PRICE_VISIBILITIES)
  priceVisibility?: (typeof PRICE_VISIBILITIES)[number];

  @IsOptional()
  @IsString()
  @MaxLength(2048)
  imageUrl?: string | null;

  /// Every picture in display order; the first becomes the cover. When sent,
  /// replaces the whole gallery. Clients that only know `imageUrl` (the mobile
  /// apps) omit it and keep working.
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(2048, { each: true })
  imageUrls?: string[];

  // Nested objects are only validated when declared nested; without this an
  // unknown status reached Prisma and surfaced as a 500.
  @IsOptional()
  @ValidateNested()
  @Type(() => InventoryDto)
  inventory?: InventoryDto | null;

  // ── Academic placement ────────────────────────────────────────────
  // A book may be attached at any depth. Attaching it to a speciality alone
  // is valid and is what makes it show up under that speciality.
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  fieldIds?: string[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  yearIds?: string[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  subjectIds?: string[];

  /// On create only: also put the new book at the end of this storefront
  /// shelf (HomeSection of kind "books"), e.g. «جديد معرض الكتاب SILA».
  @IsOptional()
  @IsString()
  homeSectionId?: string | null;
}
