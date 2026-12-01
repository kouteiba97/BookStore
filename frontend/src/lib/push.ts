import api from "./api";

/**
 * «نبّهني بحالة طلبي»: Web Push in the customer's own browser — free, no app,
 * no account needed. The browser keeps a subscription; the API sends to it
 * whenever the shop moves the order (confirmed, shipped / ready, delivered).
 *
 * Android (Chrome, Samsung, Firefox) and computers: works in the browser.
 * iPhone/iPad: only once the site is added to the home screen (Apple's rule).
 */

export type PushSupport = "ok" | "unsupported" | "ios-install" | "denied";

export function pushSupport(): PushSupport {
  if (typeof window === "undefined") return "unsupported";
  const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const standalone =
    window.matchMedia?.("(display-mode: standalone)").matches || (navigator as unknown as { standalone?: boolean }).standalone === true;
  if (ios && !standalone && !("PushManager" in window)) return "ios-install";
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
    return ios ? "ios-install" : "unsupported";
  }
  if (Notification.permission === "denied") return "denied";
  return "ok";
}

function keyBytes(base64: string): Uint8Array<ArrayBuffer> {
  const pad = "=".repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + pad).replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

/** Ask permission (once) and return this browser's subscription. */
async function browserSubscription(): Promise<PushSubscriptionJSON> {
  const permission = await Notification.requestPermission();
  if (permission !== "granted") throw new Error(permission === "denied" ? "denied" : "dismissed");

  const reg = await navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`);
  await navigator.serviceWorker.ready;
  const existing = await reg.pushManager.getSubscription();
  if (existing) return existing.toJSON();

  const { publicKey } = await api.get<{ publicKey: string }>("/push/key").then((r) => r.data);
  const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) });
  return sub.toJSON();
}

// Orders this device follows, to show «مفعّل» instead of the button again.
const FOLLOWED = "bayan-followed-orders-v1";

export function isFollowing(reference: string): boolean {
  try {
    return (JSON.parse(localStorage.getItem(FOLLOWED) ?? "[]") as string[]).includes(reference);
  } catch {
    return false;
  }
}

function remember(reference: string) {
  try {
    const list = (JSON.parse(localStorage.getItem(FOLLOWED) ?? "[]") as string[]).filter((r) => r !== reference);
    localStorage.setItem(FOLLOWED, JSON.stringify([reference, ...list].slice(0, 30)));
  } catch {
    /* storage blocked: the button just shows again next visit */
  }
}

/** A guest (or anyone) follows one order: its number + the phone it was placed with. */
export async function followOrder(reference: string, phone: string) {
  const subscription = await browserSubscription();
  await api.post(`/orders/${encodeURIComponent(reference)}/push`, { phone, subscription });
  remember(reference);
}

/** A logged-in customer: this device hears about every order of the account. */
export async function followAccount() {
  const subscription = await browserSubscription();
  await api.post("/account/push", { subscription });
  try {
    localStorage.setItem("bayan-account-push-v1", "1");
  } catch {
    /* ignore */
  }
}

export function accountPushOn(): boolean {
  try {
    return localStorage.getItem("bayan-account-push-v1") === "1" && Notification.permission === "granted";
  } catch {
    return false;
  }
}
