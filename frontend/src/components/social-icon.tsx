import type { storeSocial } from "@/lib/store-info";

type SocialKind = (typeof storeSocial)[number]["key"];

const PATHS: Record<SocialKind, React.ReactNode> = {
  facebook: <path d="M14 8.5V6.8c0-.8.2-1.3 1.4-1.3H17V2.2A21 21 0 0 0 14.6 2C12.2 2 10.6 3.4 10.6 6.1v2.4H8v3.3h2.6V22H14V11.8h2.7l.4-3.3H14Z" />,
  instagram: (
    <path d="M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10Zm0 8.2a3.2 3.2 0 1 1 0-6.4 3.2 3.2 0 0 1 0 6.4ZM17.3 5.5a1.2 1.2 0 1 0 0 2.4 1.2 1.2 0 0 0 0-2.4ZM21.9 7.9c0-1.4-.4-2.6-1.4-3.7A5.2 5.2 0 0 0 16.8 2.8C15.3 2.7 8.7 2.7 7.2 2.8c-1.4.1-2.7.5-3.7 1.4A5.2 5.2 0 0 0 2.1 7.9C2 9.4 2 14.6 2.1 16.1c.1 1.4.4 2.6 1.4 3.7a5.2 5.2 0 0 0 3.7 1.4c1.5.1 8.1.1 9.6 0 1.4-.1 2.7-.4 3.7-1.4a5.2 5.2 0 0 0 1.4-3.7c.1-1.5.1-6.7 0-8.2ZM19.8 18a3 3 0 0 1-1.7 1.7c-1.2.5-3.9.4-5.1.4s-4 .1-5.1-.4A3 3 0 0 1 6.2 18c-.5-1.2-.4-3.9-.4-5.1s-.1-4 .4-5.1A3 3 0 0 1 7.9 6.1c1.2-.5 3.9-.4 5.1-.4s4-.1 5.1.4a3 3 0 0 1 1.7 1.7c.5 1.2.4 3.9.4 5.1s.1 4-.4 5.1Z" />
  ),
  tiktok: <path d="M19.6 8.3a6.3 6.3 0 0 1-3.7-1.2v6.8a5.9 5.9 0 1 1-5.1-5.9v3.1a2.9 2.9 0 1 0 2 2.8V2h3.1a3.7 3.7 0 0 0 3.7 3.4v2.9Z" />,
};

/** The brand mark's path, to put inside a 24×24 filled <svg>. */
export function SocialIconPath({ kind }: { kind: SocialKind }) {
  return <>{PATHS[kind]}</>;
}

/** A small round icon link (footer). */
export function SocialIconLink({ kind, url, label }: { kind: SocialKind; url: string; label: string }) {
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={label}
      title={label}
      className="flex h-9 w-9 items-center justify-center rounded-full bg-gold/10 text-gold-light transition-colors hover:bg-gold/20 hover:text-white"
    >
      <svg viewBox="0 0 24 24" className="h-[18px] w-[18px]" fill="currentColor" aria-hidden="true">
        {PATHS[kind]}
      </svg>
    </a>
  );
}
