import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { adminPush, fetchNotifications, markNotificationsRead, type AdminNotification } from "@/lib/admin-api";
import { devicePushState, disableDevicePush, enableDevicePush, type DevicePush } from "@/lib/push";

const KIND_ICON: Record<string, string> = {
  order_new: "🛒",
  request_new: "📚",
  order_waiting: "⏰",
  pickup_waiting: "📦",
  social: "📣",
};

function ago(iso: string) {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return "الآن";
  if (s < 3600) return `منذ ${Math.floor(s / 60)} د`;
  if (s < 86400) return `منذ ${Math.floor(s / 3600)} س`;
  return new Date(iso).toLocaleDateString("ar-DZ", { day: "numeric", month: "short" });
}

/**
 * The owner's bell: everything that needs attention (new orders, book
 * requests, orders waiting too long, social posting paused), newest first,
 * with the unread count. Polls every 30 s; the same events also reach
 * Telegram and — once turned on here — this device's notifications.
 */
export function NotificationBell() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();
  const qc = useQueryClient();

  const { data } = useQuery({
    queryKey: ["admin-notifications"],
    queryFn: () => fetchNotifications(30),
    refetchInterval: 30_000,
    refetchIntervalInBackground: false,
  });
  const unread = data?.unread ?? 0;

  // A new order shows in the pending badge and lists without a reload.
  const lastTop = useRef<string | undefined>(undefined);
  useEffect(() => {
    const top = data?.items[0]?.id;
    if (lastTop.current && top && top !== lastTop.current) qc.invalidateQueries({ queryKey: ["admin-orders"] });
    lastTop.current = top;
  }, [data, qc]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const read = useMutation({
    mutationFn: (ids?: string[]) => markNotificationsRead(ids),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["admin-notifications"] }),
  });

  function openItem(n: AdminNotification) {
    if (!n.readAt) read.mutate([n.id]);
    setOpen(false);
    if (n.link) navigate(n.link);
  }

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="relative inline-flex h-9 w-9 items-center justify-center rounded-lg border border-border/60 bg-card transition-colors hover:bg-muted"
        aria-label={unread ? `الإشعارات: ${unread} غير مقروءة` : "الإشعارات"}
        aria-expanded={open}
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="h-[18px] w-[18px]" aria-hidden="true">
          <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
          <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
        </svg>
        {unread > 0 && (
          <span className="absolute -top-1.5 -left-1.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-rose-600 px-1 text-[10px] font-bold text-white tabular-nums ring-2 ring-background">
            {unread > 99 ? "99+" : unread}
          </span>
        )}
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="الإشعارات"
          className="absolute left-0 top-11 z-50 flex max-h-[75vh] w-[min(92vw,380px)] flex-col overflow-hidden rounded-xl border border-border/70 bg-card shadow-xl animate-in fade-in slide-in-from-top-1 duration-150"
        >
          <div className="flex items-center justify-between border-b border-border/60 px-4 py-3">
            <p className="text-sm font-bold">الإشعارات</p>
            {unread > 0 && (
              <button type="button" onClick={() => read.mutate(undefined)} className="text-xs font-semibold text-primary hover:underline">
                تعليم الكل كمقروء
              </button>
            )}
          </div>

          <ul className="flex-1 divide-y divide-border/50 overflow-y-auto">
            {!data ? (
              <li className="p-4"><div className="h-12 animate-pulse rounded-lg bg-muted" /></li>
            ) : data.items.length === 0 ? (
              <li className="px-4 py-10 text-center text-sm text-muted-foreground">لا إشعارات بعد. ستظهر هنا الطلبات الجديدة وكل ما يحتاج تدخّلك.</li>
            ) : (
              data.items.map((n) => (
                <li key={n.id}>
                  <button
                    type="button"
                    onClick={() => openItem(n)}
                    className={`flex w-full gap-3 px-4 py-3 text-right transition-colors hover:bg-muted/50 ${n.readAt ? "" : "bg-primary/[0.04]"}`}
                  >
                    <span className="mt-0.5 text-base leading-none" aria-hidden="true">{KIND_ICON[n.kind] ?? "🔔"}</span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-start justify-between gap-2">
                        <span className={`text-sm leading-snug ${n.readAt ? "font-medium" : "font-bold"}`}>{n.title.replace(/^[^\p{L}\d]+/u, "")}</span>
                        <span className="shrink-0 text-[10px] text-muted-foreground">{ago(n.createdAt)}</span>
                      </span>
                      <span className="mt-0.5 line-clamp-2 block text-xs text-muted-foreground">{n.body}</span>
                    </span>
                    {!n.readAt && <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-primary" aria-label="غير مقروء" />}
                  </button>
                </li>
              ))
            )}
          </ul>

          <DevicePushRow />
        </div>
      )}
    </div>
  );
}

/** Turn this device's notifications on/off, with an honest word when it can't. */
function DevicePushRow() {
  const [state, setState] = useState<DevicePush | "working" | null>(null);
  const [tested, setTested] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    devicePushState().then((s) => live && setState(s)).catch(() => live && setState("unsupported"));
    return () => {
      live = false;
    };
  }, []);

  if (state === null) return null;

  const hint: Partial<Record<DevicePush, string>> = {
    "ios-install": "على الآيفون: أضف لوحة التحكم إلى الشاشة الرئيسية (زر المشاركة ← إضافة إلى الشاشة الرئيسية) لتصلك الإشعارات.",
    denied: "الإشعارات محظورة لهذا الموقع في المتصفح. فعّلها من إعدادات الموقع.",
    unsupported: "هذا المتصفح لا يدعم الإشعارات. جرّب Chrome.",
  };

  return (
    <div className="border-t border-border/60 bg-muted/30 px-4 py-3">
      {state in hint ? (
        <p className="text-xs leading-relaxed text-muted-foreground">{hint[state as DevicePush]}</p>
      ) : (
        <div className="flex items-center justify-between gap-2">
          <p className="text-xs text-muted-foreground">
            {state === "on" ? "تصلك الإشعارات على هذا الجهاز." : "استقبل الإشعارات على هذا الجهاز (هاتف أو حاسوب)."}
          </p>
          <div className="flex shrink-0 gap-1.5">
            {state === "on" && (
              <button
                type="button"
                onClick={async () => {
                  const r = await adminPush.test().catch(() => ({ sent: 0 }));
                  setTested(r.sent ? "أُرسل ✓" : "لم يصل");
                }}
                className="rounded-lg border border-border px-2.5 py-1 text-[11px] font-semibold hover:bg-muted"
              >
                {tested ?? "تجربة"}
              </button>
            )}
            <button
              type="button"
              disabled={state === "working"}
              onClick={async () => {
                const was = state;
                setState("working");
                try {
                  setState(was === "on" ? await disableDevicePush() : await enableDevicePush());
                } catch {
                  setState(was);
                }
              }}
              className={`rounded-lg px-2.5 py-1 text-[11px] font-bold ${state === "on" ? "border border-border hover:bg-muted" : "bg-primary text-primary-foreground hover:brightness-110"}`}
            >
              {state === "working" ? "…" : state === "on" ? "إيقاف" : "تفعيل"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
