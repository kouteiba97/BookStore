import { useState } from "react";
import { followAccount, followOrder, isFollowing, accountPushOn, pushSupport } from "@/lib/push";

type State = "idle" | "working" | "on" | "denied" | "error";

/**
 * «نبّهني بحالة طلبي» — one tap, and the customer's phone tells them when the
 * order is confirmed, shipped / ready at the shop, and delivered. Explains
 * plainly when the phone cannot (iPhone outside the home screen, blocked).
 */
export function NotifyMe({ reference, phone, account = false }: { reference?: string; phone?: string; account?: boolean }) {
  const support = pushSupport();
  const already = account ? accountPushOn() : reference ? isFollowing(reference) : false;
  const [state, setState] = useState<State>(already ? "on" : support === "denied" ? "denied" : "idle");

  if (support === "unsupported") return null;

  if (support === "ios-install") {
    return (
      <Box>
        <BellIcon />
        <p className="text-xs leading-relaxed text-muted-foreground">
          لتصلك إشعارات طلبك على الآيفون: اضغط زر المشاركة{" "}
          <span aria-hidden="true">⬆️</span> ثم «إضافة إلى الشاشة الرئيسية»، وافتح الموقع من هناك.
        </p>
      </Box>
    );
  }

  if (state === "on") {
    return (
      <Box>
        <BellIcon on />
        <p className="text-xs font-semibold text-primary">
          {account ? "إشعارات طلباتك مفعّلة على هذا الجهاز." : "الإشعارات مفعّلة: سنخبرك على هذا الجهاز بكل تغيير في طلبك."}
        </p>
      </Box>
    );
  }

  if (state === "denied") {
    return (
      <Box>
        <BellIcon />
        <p className="text-xs leading-relaxed text-muted-foreground">
          الإشعارات محظورة لهذا الموقع في المتصفح. فعّلها من إعدادات الموقع (رمز القفل بجانب العنوان)، أو تابع طلبك من صفحة التتبّع.
        </p>
      </Box>
    );
  }

  async function turnOn() {
    setState("working");
    try {
      if (account) await followAccount();
      else await followOrder(reference!, phone!);
      setState("on");
    } catch (err) {
      setState(err instanceof Error && err.message === "denied" ? "denied" : err instanceof Error && err.message === "dismissed" ? "idle" : "error");
    }
  }

  return (
    <div className="flex flex-col gap-1.5">
      <button
        type="button"
        onClick={turnOn}
        disabled={state === "working"}
        className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl border border-gold/50 bg-gold-light/40 text-sm font-bold text-foreground transition-colors hover:bg-gold-light/70 disabled:opacity-60"
      >
        <BellIcon />
        {state === "working" ? "لحظة…" : account ? "فعّل إشعارات طلباتي على هذا الجهاز" : "نبّهني بحالة طلبي"}
      </button>
      <p className="text-center text-[11px] text-muted-foreground">
        {state === "error" ? "تعذّر التفعيل. أعد المحاولة بعد قليل." : "إشعار على هاتفك عند التأكيد والشحن والتسليم — مجانًا، دون تطبيق."}
      </p>
    </div>
  );
}

function Box({ children }: { children: React.ReactNode }) {
  return <div className="flex items-start gap-2 rounded-xl border border-border/60 bg-muted/30 px-3 py-2.5">{children}</div>;
}

function BellIcon({ on = false }: { on?: boolean }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={`h-4 w-4 shrink-0 ${on ? "text-primary" : "text-gold-ink"}`} aria-hidden="true">
      <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
      <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
      {on && <path d="m9 11 2 2 4-4" />}
    </svg>
  );
}
