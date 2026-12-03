export function BrandMark({ className = 'brand-mark', size = 48 }: { className?: string; size?: number }) {
  return <img className={className}
    src="/icons/ai-anywhere-192.png" alt="" width={size} height={size} />;
}
