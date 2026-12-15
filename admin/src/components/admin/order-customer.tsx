import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { fetchStoreProfile } from "@/lib/money-api";
import { markOrderQuoted, updateOrderShipping } from "@/lib/admin-api";
import type { AdminOrder } from "@/lib/admin-types";
import { Button, Surface, inputClass } from "@/components/admin/primitives";
import { useToast } from "@/components/admin/toaster";

/**
 * Keeping the customer informed, at zero cost: a ready WhatsApp message for
 * each step of the order, and the delivery company + tracking number that
 * appear on the customer's /track page.
 */

const PUBLIC_SITE_URL = (import.meta.env.VITE_PUBLIC_SITE_URL ?? "http://localhost:5173/").replace(/\/?$/, "/");

/** "0555123456" → "213555123456" for wa.me. */
export function waNumber(phone: string) {
  const c = phone.replace(/\D/g, "");
  return c.startsWith("213") ? c : c.startsWith("0") ? `213${c.slice(1)}` : c;
}

const dzd = (v: string | number) => `${Number(v).toLocaleString("ar-DZ", { maximumFractionDigits: 0 })} دج`;

/** The message the customer should receive for the order's current status. */
export function statusMessage(order: AdminOrder, store?: { name: string; address: string | null }): string {
  const ref = order.reference ? ` رقم ${order.reference}` : "";
  const hello = `السلام عليكم ${order.firstName}،`;
  const track = order.reference ? `\nتتبّع طلبك: ${PUBLIC_SITE_URL}track?ref=${order.reference}` : "";
  const books = order.items.map((it) => `📚 ${it.bookTitle}${it.quantity > 1 ? ` × ${it.quantity}` : ""}`).join("\n");

  if (order.fulfillment === "pickup") {
    // From «المتجر والباقة» (the invoice identity), so each store sends its own.
    const where = [store?.name || "المكتبة", store?.address].filter(Boolean).join("، ");
    switch (order.status) {
      case "pending":
        return `${hello}\nمعك مكتبة البيان بخصوص طلبك${ref} (استلام من المكتبة):\n${books}\n\nنودّ تأكيد الطلب معك. هل يناسبك أن نتصل بك الآن؟`;
      case "confirmed":
        return `${hello}\nتم تأكيد طلبك${ref} ✅\n${books}\n\nالمبلغ: ${dzd(order.total)}، تدفعه عند الاستلام في المكتبة.\nنجهّزه الآن وسنراسلك عندما يصبح جاهزًا.${track}`;
      case "shipped":
        return `${hello}\nطلبك${ref} جاهز للاستلام 📦\nتجده في ${where}.\nالمبلغ: ${dzd(order.total)}.${track}`;
      case "delivered":
        return `${hello}\nشكرًا على زيارتك واستلام طلبك${ref}. يسعدنا خدمتك دائمًا 🌿`;
      case "cancelled":
        return `${hello}\nتم إلغاء طلبك${ref}. إن كان لديك أي استفسار فنحن في الخدمة.`;
    }
  }

  switch (order.status) {
    case "pending":
      return `${hello}\nمعك مكتبة البيان بخصوص طلبك${ref}:\n${books}\n\nنودّ تأكيد الطلب معك قبل الشحن. هل يناسبك أن نتصل بك الآن؟`;
    case "confirmed":
      return `${hello}\nتم تأكيد طلبك${ref} ✅\n${books}\n\nالمبلغ عند الاستلام: ${dzd(order.total)} (شامل التوصيل).\nنجهّزه الآن وسنراسلك عند الشحن.${track}`;
    case "shipped":
      return [
        `${hello}`,
        `تم شحن طلبك${ref} 📦`,
        order.carrier ? `شركة التوصيل: ${order.carrier}` : "",
        order.trackingNumber ? `رقم التتبّع: ${order.trackingNumber}` : "",
        `المبلغ عند الاستلام: ${dzd(order.total)}.${track}`,
      ].filter(Boolean).join("\n");
    case "delivered":
      return `${hello}\nوصلك طلبك${ref} بحمد الله. شكرًا لثقتك بمكتبة البيان 🌿\nيسعدنا خدمتك دائمًا.`;
    case "cancelled":
      return `${hello}\nتم إلغاء طلبك${ref}. إن كان لديك أي استفسار فنحن في الخدمة.`;
  }
}

const PICKUP_NOTIFY_LABEL: Partial<Record<AdminOrder["status"], string>> = {
  shipped: "أبلغ الزبون أن الطلب جاهز للاستلام",
  delivered: "اشكر الزبون",
};

const NOTIFY_LABEL: Record<AdminOrder["status"], string> = {
  pending: "راسل الزبون لتأكيد الطلب",
  confirmed: "أبلغ الزبون بالتأكيد",
  shipped: "أبلغ الزبون بالشحن",
  delivered: "اشكر الزبون",
  cancelled: "أبلغ الزبون بالإلغاء",
};

export function NotifyCustomerButton({ order }: { order: AdminOrder }) {
  const { data: store } = useQuery({ queryKey: ["store-profile"], queryFn: fetchStoreProfile, staleTime: 10 * 60_000 });
  const href = `https://wa.me/${waNumber(order.phone)}?text=${encodeURIComponent(statusMessage(order, store))}`;
  return (
    <div className="flex flex-col gap-1.5">
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex h-10 w-full items-center justify-center gap-1.5 rounded-lg bg-[#1f7a4a] text-sm font-semibold text-white transition-colors hover:bg-[#19663d]"
      >
        <svg viewBox="0 0 24 24" fill="currentColor" className="h-4 w-4" aria-hidden="true">
          <path d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2Zm4.5 12.1c-.2-.1-1.5-.7-1.7-.8-.2-.1-.4-.1-.6.1l-.8 1c-.1.2-.3.2-.5.1a6.7 6.7 0 0 1-3.3-2.9c-.3-.4.2-.4.7-1.4.1-.2 0-.3 0-.4l-.8-1.8c-.2-.5-.4-.4-.6-.4h-.5a1 1 0 0 0-.7.3 3 3 0 0 0-.9 2.2 5.2 5.2 0 0 0 1.1 2.7 11.8 11.8 0 0 0 4.5 4c1.7.7 2.3.8 3.2.7a2.7 2.7 0 0 0 1.8-1.3 2.2 2.2 0 0 0 .2-1.3c-.1-.1-.3-.2-.5-.3Z" />
        </svg>
        إبلاغ الزبون عبر واتساب
      </a>
      <p className="text-center text-[11px] text-muted-foreground">{(order.fulfillment === "pickup" && PICKUP_NOTIFY_LABEL[order.status]) || NOTIFY_LABEL[order.status]} — رسالة جاهزة تعدّلها قبل الإرسال</p>
    </div>
  );
}

/** Carrier + tracking number. Saved separately from the order lines. */
export function ShippingCard({ order }: { order: AdminOrder }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [carrier, setCarrier] = useState(order.carrier ?? "");
  const [tracking, setTracking] = useState(order.trackingNumber ?? "");

  useEffect(() => {
    setCarrier(order.carrier ?? "");
    setTracking(order.trackingNumber ?? "");
  }, [order.carrier, order.trackingNumber]);

  const dirty = carrier.trim() !== (order.carrier ?? "") || tracking.trim() !== (order.trackingNumber ?? "");

  const save = useMutation({
    mutationFn: () => updateOrderShipping(order.id, { carrier: carrier.trim() || null, trackingNumber: tracking.trim() || null }),
    onSuccess: () => {
      toast.success("حُفظت بيانات الشحن — تظهر للزبون في صفحة التتبّع");
      qc.invalidateQueries({ queryKey: ["admin-order", order.id] });
    },
    onError: () => toast.error("تعذّر حفظ بيانات الشحن"),
  });

  return (
    <Surface className="overflow-hidden">
      <div className="border-b border-border/60 px-5 py-3">
        <h3 className="text-sm font-bold">الشحن</h3>
        <p className="mt-0.5 text-[11px] text-muted-foreground">يظهر للزبون في صفحة «تتبّع طلبك» وفي رسالة الشحن.</p>
      </div>
      <form
        className="space-y-3 px-5 py-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (dirty) save.mutate();
        }}
      >
        <label className="block text-xs font-medium text-muted-foreground">
          شركة التوصيل
          <input className={`${inputClass} mt-1`} value={carrier} onChange={(e) => setCarrier(e.target.value)} placeholder="Yalidine, ZR Express…" maxLength={60} list="carriers" />
          <datalist id="carriers">
            <option value="Yalidine" />
            <option value="ZR Express" />
            <option value="Maystro Delivery" />
            <option value="Ecotrack" />
            <option value="بريد الجزائر" />
            <option value="توصيل المكتبة" />
          </datalist>
        </label>
        <label className="block text-xs font-medium text-muted-foreground">
          رقم التتبّع
          <input className={`${inputClass} mt-1 font-mono`} dir="ltr" value={tracking} onChange={(e) => setTracking(e.target.value)} placeholder="YAL-12345678" maxLength={80} />
        </label>
        <Button type="submit" size="sm" variant="secondary" disabled={!dirty || save.isPending} className="w-full">
          {save.isPending ? "جاري الحفظ…" : "حفظ بيانات الشحن"}
        </Button>
      </form>
    </Surface>
  );
}

// ── Price on request: the quote ─────────────────────────

/**
 * The WhatsApp message that answers a request: every book with its price,
 * the delivery fee, the total and how to confirm.
 */
export function quoteMessage(order: AdminOrder, store?: { name: string } | null): string {
  const shop = store?.name || "مكتبة البيان";
  const ref = order.reference ? ` رقم ${order.reference}` : "";
  const pickup = order.fulfillment === "pickup";
  const discount = Number(order.discount ?? 0);
  return [
    `السلام عليكم ${order.firstName}،`,
    `معك ${shop} بخصوص طلبك${ref}. إليك السعر:`,
    "",
    ...order.items.map((it) => `📚 ${it.bookTitle} × ${it.quantity} — ${dzd(Number(it.unitPrice) * it.quantity)}`),
    "",
    `مجموع الكتب: ${dzd(order.subtotal)}`,
    pickup ? "الاستلام من المكتبة: مجانًا" : `التوصيل إلى ${order.wilaya}: ${Number(order.shippingCost) > 0 ? dzd(order.shippingCost) : "مجانًا"}`,
    ...(discount > 0 ? [`تخفيض: − ${dzd(discount)}`] : []),
    `المبلغ الإجمالي: ${dzd(order.total)} — تدفعه عند الاستلام.`,
    "",
    "للتأكيد ردّ على هذه الرسالة بـ «موافق»، ونجهّز طلبك فورًا.",
    ...(order.reference ? [`تتبّع طلبك: ${PUBLIC_SITE_URL}track?ref=${order.reference}`] : []),
  ].join("\n");
}

/**
 * «إرسال السعر»: what the customer will be told, checked before it goes, and
 * the button that opens WhatsApp with it and marks the request as quoted.
 * Prices and the delivery fee are set in «تعديل الطلب».
 */
export function QuoteCard({ order, onEdit }: { order: AdminOrder; onEdit: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const { data: store } = useQuery({ queryKey: ["store-profile"], queryFn: fetchStoreProfile, staleTime: 10 * 60_000 });
  const mark = useMutation({
    mutationFn: () => markOrderQuoted(order.id),
    onSuccess: (o) => {
      qc.setQueryData(["admin-order", order.id], o);
      qc.invalidateQueries({ queryKey: ["admin-orders"] });
      toast.success("سُجّل: أُرسل السعر للزبون");
    },
    onError: () => toast.error("لم يُسجَّل الإرسال — أعد المحاولة"),
  });

  const pickup = order.fulfillment === "pickup";
  const unpriced = order.items.filter((it) => Number(it.unitPrice) <= 0);
  const noShipping = !pickup && Number(order.shippingCost) === 0;
  const href = `https://wa.me/${waNumber(order.phone)}?text=${encodeURIComponent(quoteMessage(order, store))}`;

  return (
    <Surface className="space-y-3 p-5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="text-base font-bold">{order.quotedAt ? "أُرسل السعر — بانتظار موافقة الزبون" : "بانتظار التسعير"}</p>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {order.quotedAt
              ? `أُرسل في ${new Date(order.quotedAt).toLocaleString("ar-DZ")}. عند موافقته اضغط «تأكيد» في مسار الطلب.`
              : "راجع الأسعار وتكلفة التوصيل، ثم أرسلها للزبون على واتساب."}
          </p>
        </div>
        <Button variant="secondary" size="sm" onClick={onEdit}>تعديل الأسعار والتوصيل</Button>
      </div>

      <ul className="divide-y divide-border/50 rounded-lg ring-1 ring-border/60">
        {order.items.map((it) => {
          const now = it.book?.price != null ? Number(it.book.price) : null;
          const differs = now !== null && now > 0 && now !== Number(it.unitPrice);
          return (
            <li key={it.id} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
              <span className="min-w-0 flex-1 truncate">{it.bookTitle} <span className="text-muted-foreground">× {it.quantity}</span></span>
              <span className="shrink-0 text-left">
                <span className={Number(it.unitPrice) > 0 ? "font-semibold" : "font-semibold text-amber-700"}>
                  {Number(it.unitPrice) > 0 ? dzd(Number(it.unitPrice) * it.quantity) : "بلا سعر"}
                </span>
                {differs && <span className="block text-[10.5px] text-muted-foreground">سعر الكتالوج الآن: {dzd(now!)}</span>}
              </span>
            </li>
          );
        })}
      </ul>
      <dl className="space-y-1 text-sm">
        <div className="flex justify-between"><dt className="text-muted-foreground">{pickup ? "الاستلام" : `التوصيل إلى ${order.wilaya}`}</dt><dd className="font-semibold">{pickup ? "مجانًا" : Number(order.shippingCost) > 0 ? dzd(order.shippingCost) : "لم تُحدَّد"}</dd></div>
        <div className="flex justify-between border-t border-border/60 pt-1.5"><dt className="font-bold">المبلغ الإجمالي</dt><dd className="font-bold text-primary">{dzd(order.total)}</dd></div>
      </dl>

      {unpriced.length > 0 && (
        <p role="alert" className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800 ring-1 ring-amber-200">
          {unpriced.length === 1 ? "كتاب بلا سعر" : `${unpriced.length} كتب بلا سعر`} — حدّد السعر في «تعديل الأسعار والتوصيل» قبل الإرسال.
        </p>
      )}
      {unpriced.length === 0 && noShipping && (
        <p className="rounded-lg bg-muted/50 px-3 py-2 text-xs text-muted-foreground">
          تكلفة التوصيل 0 — ستُرسل «مجانًا». حدّدها أولًا إن لم يكن التوصيل مجانيًا.
        </p>
      )}

      {unpriced.length > 0 ? (
        <Button className="h-10 w-full" disabled>إرسال السعر على واتساب</Button>
      ) : (
        <a
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          onClick={() => mark.mutate()}
          className="inline-flex h-10 w-full items-center justify-center gap-1.5 rounded-lg bg-[#1f7a4a] text-sm font-semibold text-white transition-colors hover:bg-[#19663d]"
        >
          {order.quotedAt ? "إعادة إرسال السعر على واتساب" : "إرسال السعر على واتساب"}
        </a>
      )}
      <p className="text-center text-[11px] text-muted-foreground">يفتح واتساب برسالة جاهزة، ويصبح الطلب «أُرسل السعر». يرى الزبون المبلغ في صفحة التتبّع.</p>
    </Surface>
  );
}
