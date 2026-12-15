import { useStoreSettings } from "@/lib/store-settings";
import { Input } from "@/components/ui/input";
import { WilayaSelect } from "@/components/wilaya-select";
import type { CustomerForm } from "@/lib/customer-form";
import type { Fulfillment } from "@/lib/types";
import { storeLocation } from "@/lib/store-info";

/**
 * The delivery details a customer gives at checkout — one form for the
 * single-book dialog, the cart checkout and the account profile, so the rules
 * and the wording never drift apart.
 */

export function CustomerFields({ f, compact = false, pickup = false }: { f: CustomerForm; compact?: boolean; pickup?: boolean }) {
  const { form, errors, set } = f;
  const h = compact ? "h-9" : "h-11";
  return (
    <div className="flex flex-col gap-3.5">
      <div className="grid grid-cols-2 gap-3">
        <Field label="الاسم" error={errors.firstName} htmlFor="cf-first">
          <Input id="cf-first" autoComplete="given-name" value={form.firstName} onChange={(e) => set("firstName", e.target.value)} placeholder="محمد" aria-invalid={!!errors.firstName} className={h} />
        </Field>
        <Field label="اللقب" error={errors.lastName} htmlFor="cf-last">
          <Input id="cf-last" autoComplete="family-name" value={form.lastName} onChange={(e) => set("lastName", e.target.value)} placeholder="بن علي" aria-invalid={!!errors.lastName} className={h} />
        </Field>
      </div>

      <Field label="رقم الهاتف" hint="سنتصل بك على هذا الرقم لتأكيد الطلب" error={errors.phone} htmlFor="cf-phone">
        <Input
          id="cf-phone"
          type="tel"
          inputMode="tel"
          autoComplete="tel"
          dir="ltr"
          value={form.phone}
          onChange={(e) => set("phone", e.target.value)}
          placeholder="05 XX XX XX XX"
          aria-invalid={!!errors.phone}
          className={`${h} text-left`}
        />
      </Field>

      {!pickup && (
        <>
          <Field label="الولاية" error={errors.wilaya}>
            <WilayaSelect value={form.wilaya} onChange={(v) => set("wilaya", v)} error={!!errors.wilaya} />
          </Field>

          <Field label="العنوان" error={errors.address} htmlFor="cf-address">
            <textarea
              id="cf-address"
              autoComplete="street-address"
              value={form.address}
              onChange={(e) => set("address", e.target.value)}
              rows={2}
              placeholder="الحي، الشارع، رقم المنزل، البلدية…"
              aria-invalid={!!errors.address}
              className="w-full resize-none rounded-lg border border-input bg-transparent px-3 py-2 text-sm outline-none transition-colors focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/40 aria-invalid:border-destructive aria-invalid:ring-2 aria-invalid:ring-destructive/20"
            />
          </Field>
        </>
      )}
    </div>
  );
}

function Field({
  label,
  hint,
  error,
  htmlFor,
  children,
}: {
  label: string;
  hint?: string;
  error?: string;
  htmlFor?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={htmlFor} className="text-sm font-medium">
        {label} <span className="text-destructive">*</span>
      </label>
      {children}
      {error ? (
        <span role="alert" className="text-xs font-medium text-destructive">{error}</span>
      ) : hint ? (
        <span className="text-xs text-muted-foreground">{hint}</span>
      ) : null}
    </div>
  );
}

/** The reassurance under every "send order" button. */
export function PayOnDeliveryNote() {
  const { requestMode } = useStoreSettings();
  return (
    <p className="flex items-start justify-center gap-1.5 text-center text-xs leading-relaxed text-muted-foreground">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary/70" aria-hidden="true">
        <rect x="3" y="11" width="18" height="10" rx="2" />
        <path d="M7 11V7a5 5 0 0 1 10 0v4" />
      </svg>
      {requestMode
        ? "لن تدفع شيئًا الآن — الدفع عند الاستلام، بعد أن توافق على السعر."
        : "لن تدفع شيئًا الآن — الدفع عند الاستلام بعد تأكيد الطلب هاتفيًا."}
    </p>
  );
}

/**
 * «توصيل» or «استلام من المكتبة», as two big cards: the choice decides which
 * fields the form asks for and what the customer is told next.
 */
export function FulfillmentChoice({ value, onChange }: { value: Fulfillment; onChange: (v: Fulfillment) => void }) {
  const options: { v: Fulfillment; title: string; body: string; icon: React.ReactNode }[] = [
    {
      v: "delivery",
      title: "توصيل إلى المنزل",
      body: "إلى كل الولايات. تكلفة التوصيل تُحدَّد عند التأكيد.",
      icon: <path d="M3 7h11v8H3zM14 10h4l3 3v2h-7zM7 18.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3ZM17 18.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3Z" />,
    },
    {
      v: "pickup",
      title: "استلام من المكتبة",
      body: `مجانًا، من المكتبة في قسنطينة.`,
      icon: <path d="M3 9l1-5h16l1 5M4 9v11h16V9M3 9h18M9 20v-6h6v6" />,
    },
  ];
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1.5 text-sm font-medium">طريقة الاستلام</legend>
      <div className="grid grid-cols-2 gap-2.5" role="radiogroup">
        {options.map((o) => {
          const on = value === o.v;
          return (
            <button
              key={o.v}
              type="button"
              role="radio"
              aria-checked={on}
              onClick={() => onChange(o.v)}
              className={`flex flex-col items-start gap-1 rounded-xl border-2 p-3 text-right transition-colors ${
                on ? "border-primary bg-primary/5" : "border-border hover:border-primary/40"
              }`}
            >
              <span className="flex w-full items-center gap-2">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className={`h-5 w-5 shrink-0 ${on ? "text-primary" : "text-muted-foreground"}`} aria-hidden="true">
                  {o.icon}
                </svg>
                <span className="flex-1 text-sm font-bold">{o.title}</span>
                <span className={`flex h-4 w-4 items-center justify-center rounded-full border-2 ${on ? "border-primary" : "border-border"}`} aria-hidden="true">
                  {on && <span className="h-2 w-2 rounded-full bg-primary" />}
                </span>
              </span>
              <span className="text-xs leading-relaxed text-muted-foreground">{o.body}</span>
            </button>
          );
        })}
      </div>
      {value === "pickup" && (
        <p className="flex items-start gap-1.5 rounded-lg bg-muted/50 px-3 py-2 text-xs leading-relaxed text-muted-foreground">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary/70" aria-hidden="true">
            <path d="M12 22s7-6.2 7-12a7 7 0 1 0-14 0c0 5.8 7 12 7 12Z" />
            <circle cx="12" cy="10" r="2.5" />
          </svg>
          <span>
            {storeLocation.addressAr} ·{" "}
            <a href={storeLocation.openUrl} target="_blank" rel="noopener noreferrer" className="font-semibold text-primary hover:underline">
              الخريطة
            </a>
            <br />
            نتصل بك لتأكيد الطلب، ونراسلك عندما يصبح جاهزًا للاستلام.
          </span>
        </p>
      )}
    </fieldset>
  );
}
