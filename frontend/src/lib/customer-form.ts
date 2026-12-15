import { useState } from "react";
import type { CheckoutCustomer } from "./types";

/** State and rules of the delivery-details form (see components/customer-fields). */

export const EMPTY_CUSTOMER: CheckoutCustomer = {
  firstName: "",
  lastName: "",
  phone: "",
  wilaya: "",
  address: "",
};

type Errors = Partial<Record<keyof CheckoutCustomer, string>>;

/** Same rule as the API: 0555123456, +213 555 12 34 56, 00213… */
/** A mobile number, as the API requires for orders: 05/06/07 + 8 digits, or +213. */
const DZ_MOBILE = /^(?:(?:\+|00)213|0)[567]\d{8}$/;

/**
 * Where the form starts: the logged-in profile first, then what this device
 * remembers from the last order, field by field.
 */
export function initialCustomer(
  profile: { firstName: string; lastName: string; phone: string; wilaya: string | null; address: string | null } | null | undefined,
  saved: Partial<CheckoutCustomer> | undefined,
): Partial<CheckoutCustomer> | undefined {
  if (!profile) return saved;
  return {
    firstName: profile.firstName,
    lastName: profile.lastName,
    phone: profile.phone,
    wilaya: profile.wilaya || saved?.wilaya || "",
    address: profile.address || saved?.address || "",
  };
}

export function useCustomerForm(initial?: Partial<CheckoutCustomer>) {
  const [form, setForm] = useState<CheckoutCustomer>({ ...EMPTY_CUSTOMER, ...initial });
  const [errors, setErrors] = useState<Errors>({});

  const set = <K extends keyof CheckoutCustomer>(key: K, value: CheckoutCustomer[K]) => {
    setForm((f) => ({ ...f, [key]: value }));
    setErrors((e) => ({ ...e, [key]: undefined }));
  };

  /** `pickup`: collected at the shop, so no wilaya or address is asked for. */
  function validate(pickup = false): boolean {
    const e: Errors = {};
    if (!form.firstName.trim()) e.firstName = "الاسم مطلوب";
    if (!form.lastName.trim()) e.lastName = "اللقب مطلوب";
    if (!DZ_MOBILE.test(form.phone.replace(/[\s.\-()]/g, ""))) e.phone = "اكتب رقم جوال جزائري يبدأ بـ 05 أو 06 أو 07، مثل \u20660555 12 34 56\u2069";
    if (!pickup && !form.wilaya) e.wilaya = "اختر الولاية";
    if (!pickup && form.address.trim().length < 10) e.address = "اكتب العنوان كاملًا (10 أحرف على الأقل)";
    setErrors(e);
    return Object.keys(e).length === 0;
  }

  /** Trimmed values, ready to send. */
  const values = (): CheckoutCustomer => ({
    firstName: form.firstName.trim(),
    lastName: form.lastName.trim(),
    phone: form.phone.trim(),
    wilaya: form.wilaya,
    address: form.address.trim(),
  });

  return { form, setForm, errors, set, validate, values };
}

export type CustomerForm = ReturnType<typeof useCustomerForm>;
