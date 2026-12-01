import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsOptional,
  IsString,
  IsUrl,
  Matches,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { DZ_PHONE, stripPhone } from '../orders/order-public';

class SubscriptionKeysDto {
  @IsString() @MaxLength(200) p256dh: string;
  @IsString() @MaxLength(100) auth: string;
}

/** The PushSubscription a browser hands over (subscription.toJSON()). */
export class SubscriptionDto {
  @IsUrl({ protocols: ['https'], require_protocol: true }) @MaxLength(1000)
  endpoint: string;

  @ValidateNested() @Type(() => SubscriptionKeysDto)
  keys: SubscriptionKeysDto;
}

export class SubscribeDto {
  @ValidateNested() @Type(() => SubscriptionDto)
  subscription: SubscriptionDto;
}

/** A guest follows one order: they must know its phone, as on /track. */
export class FollowOrderDto extends SubscribeDto {
  @Transform(({ value }) => (typeof value === 'string' ? stripPhone(value) : value))
  @IsString()
  @Matches(DZ_PHONE, { message: 'رقم الهاتف غير صحيح' })
  phone: string;
}

export class UnsubscribeDto {
  @IsString() @MaxLength(1000)
  endpoint: string;
}

export class MarkReadDto {
  @IsOptional() @IsArray() @ArrayMaxSize(200) @IsString({ each: true })
  ids?: string[];
}
